import { type Bundle, type Implementation, type Pin, type Product, type UseNode, compareQuantities, contentId, parseQuantity } from "@honestonions/recipe-schema";

type Hold = NonNullable<Product["hold"]>;

/** Short label for a pin: the Implementation id, or "buy" ("buy:sku"). */
export function pinLabel(pin: Pin): string {
  if ("implementation" in pin) return pin.implementation;
  return pin.buy.sku ? `buy:${pin.buy.sku}` : "buy";
}

/** Every pinned dependency in a recipe: `use` nodes, and choice options that are uses (at "choice:option"). */
export function usesIn(impl: Implementation): { at: string; use: Pick<UseNode, "product" | "measured" | "select" | "hold"> }[] {
  return impl.nodes.flatMap((n) => {
    if (n.kind === "use") return [{ at: n.id, use: n }];
    if (n.kind !== "choice") return [];
    return Object.entries(n.options).flatMap(([k, o]) => ("select" in o ? [{ at: `${n.id}:${k}`, use: o }] : []));
  });
}

export interface Library {
  readonly products: ReadonlyMap<string, Product>;
  readonly implementations: ReadonlyMap<string, Implementation>;
  /** Implementations by produced Product, in load order. */
  readonly byProduct: ReadonlyMap<string, readonly Implementation[]>;
  readonly issues: readonly string[];
}

export function buildLibrary(bundles: readonly Bundle[]): Library {
  const products = new Map<string, Product>();
  const implementations = new Map<string, Implementation>();
  const byProduct = new Map<string, Implementation[]>();
  const issues: string[] = [];
  for (const b of bundles) {
    for (const p of b.products ?? []) {
      if (products.has(p.id)) issues.push(`duplicate product ${p.id}`);
      products.set(p.id, p);
    }
    for (const impl of b.implementations) {
      if (implementations.has(impl.id)) issues.push(`duplicate implementation ${impl.id}`);
      implementations.set(impl.id, impl);
      for (const out of impl.produces) {
        const list = byProduct.get(out.product) ?? [];
        list.push(impl);
        byProduct.set(out.product, list);
      }
    }
  }
  // Hold limits: the Product carries a default; a use or an Implementation's output may only tighten it.
  const loosens = (where: string, hold: Hold | undefined, productId: string) => {
    const limit = products.get(productId)?.hold?.max;
    if (!hold?.max || !limit) return;
    if ((compareQuantities(parseQuantity(hold.max), parseQuantity(limit)) ?? 0) > 0) issues.push(`${where}: hold ${hold.max} loosens ${productId}'s ${limit}`);
  };
  // Invariant 2: every use resolves: a recipe of its Product (at the locked version, if any), or a purchase.
  for (const impl of implementations.values()) {
    for (const { at: id, use: n } of usesIn(impl)) {
      const at = `${impl.id}/${id}`;
      if ("implementation" in n.select) {
        const child = implementations.get(n.select.implementation);
        if (!child) issues.push(`${at}: unknown implementation ${n.select.implementation}`);
        else if (!child.produces.some((p) => p.product === n.product)) issues.push(`${at}: ${child.id} does not produce ${n.product}`);
        else if (n.select.version && n.select.version !== contentId(child)) issues.push(`${at}: locked to ${n.select.version} but ${child.id} is ${contentId(child)}`);
      } else if ("buy" in n.select && n.measured !== "after") {
        issues.push(`${at}: a bought Product is measured as bought (measured: after)`);
      }
      loosens(at, n.hold, n.product);
    }
    for (const p of impl.produces) loosens(`${impl.id} output ${p.port}`, impl.outputs[p.port]?.hold, p.product);
  }
  return { products, implementations, byProduct, issues };
}

export function productName(lib: Library, id: string): string {
  return lib.products.get(id)?.name ?? id.replace(/-/g, " ");
}

/**
 * Implementations that use `productId`: directly (whatever they pin), or through a pinned
 * sub-recipe that does. `pin` is the Implementation chosen at the first hop.
 */
export function dependents(lib: Library, productId: string): { impl: string; via: string[]; pin: string }[] {
  const out: { impl: string; via: string[]; pin: string }[] = [];
  const seen = new Set<string>();
  const usesOf = (impl: Implementation) => usesIn(impl).map((u) => u.use);
  for (const impl of lib.implementations.values()) {
    const use = usesOf(impl).find((n) => n.product === productId);
    if (!use || seen.has(impl.id)) continue;
    seen.add(impl.id);
    out.push({ impl: impl.id, via: [productId], pin: pinLabel(use.select) });
  }
  for (let i = 0; i < out.length; i++) {
    const found = out[i]!;
    for (const impl of lib.implementations.values()) {
      if (seen.has(impl.id)) continue;
      const use = usesOf(impl).find((n) => "implementation" in n.select && n.select.implementation === found.impl);
      if (!use) continue;
      seen.add(impl.id);
      out.push({ impl: impl.id, via: [...found.via, use.product], pin: found.pin });
    }
  }
  return out;
}

import { type Bundle, type Implementation, type Product, compareQuantities, parseQuantity } from "@honestonions/recipe-schema";

type Hold = NonNullable<Product["hold"]>;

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
  // Invariant 2: every use names an Implementation of its Product.
  for (const impl of implementations.values()) {
    for (const n of impl.nodes) {
      if (n.kind !== "use") continue;
      const child = implementations.get(n.select.implementation);
      if (!child) issues.push(`${impl.id}/${n.id}: unknown implementation ${n.select.implementation}`);
      else if (!child.produces.some((p) => p.product === n.product)) issues.push(`${impl.id}/${n.id}: ${child.id} does not produce ${n.product}`);
      loosens(`${impl.id}/${n.id}`, n.hold, n.product);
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
  const usesOf = (impl: Implementation) => impl.nodes.filter((n) => n.kind === "use");
  for (const impl of lib.implementations.values()) {
    const use = usesOf(impl).find((n) => n.product === productId);
    if (!use || seen.has(impl.id)) continue;
    seen.add(impl.id);
    out.push({ impl: impl.id, via: [productId], pin: use.select.implementation });
  }
  for (let i = 0; i < out.length; i++) {
    const found = out[i]!;
    for (const impl of lib.implementations.values()) {
      if (seen.has(impl.id)) continue;
      const use = usesOf(impl).find((n) => n.select.implementation === found.impl);
      if (!use) continue;
      seen.add(impl.id);
      out.push({ impl: impl.id, via: [...found.via, use.product], pin: found.pin });
    }
  }
  return out;
}

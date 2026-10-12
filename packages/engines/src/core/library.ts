import type { Bundle, Implementation, Product } from "@honestonions/recipe-schema";

export interface Library {
  readonly products: ReadonlyMap<string, Product>;
  readonly implementations: ReadonlyMap<string, Implementation>;
  /** Implementations by produced Product, most-pinned first (load order breaks ties). */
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
  // No a-priori order (make vs buy): rank by how many parents' authors pinned each one.
  const pins = new Map<string, number>();
  for (const impl of implementations.values()) {
    for (const n of impl.nodes) {
      if (n.kind === "use" && n.select.implementation !== "any") pins.set(n.select.implementation, (pins.get(n.select.implementation) ?? 0) + 1);
    }
  }
  for (const list of byProduct.values()) list.sort((a, b) => (pins.get(b.id) ?? 0) - (pins.get(a.id) ?? 0));
  return { products, implementations, byProduct, issues };
}

export function productName(lib: Library, id: string): string {
  return lib.products.get(id)?.name ?? id.replace(/-/g, " ");
}

/** Implementations that use `productId`, directly or through intermediate Products. */
export function dependents(lib: Library, productId: string): { impl: string; via: string[] }[] {
  const out: { impl: string; via: string[] }[] = [];
  const seen = new Set<string>();
  const queue: { product: string; via: string[] }[] = [{ product: productId, via: [] }];
  while (queue.length) {
    const { product, via } = queue.shift()!;
    for (const impl of lib.implementations.values()) {
      if (seen.has(impl.id)) continue;
      if (!impl.nodes.some((n) => n.kind === "use" && n.product === product)) continue;
      seen.add(impl.id);
      const path = [...via, product];
      out.push({ impl: impl.id, via: path });
      for (const p of impl.produces) queue.push({ product: p.product, via: path });
    }
  }
  return out;
}

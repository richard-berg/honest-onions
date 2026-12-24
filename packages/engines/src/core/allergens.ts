import type { Expansion } from "./expand.ts";
import { type Library, lineage } from "./library.ts";
import { compareCodeUnits } from "./order.ts";

/**
 * Allergens of an expanded recipe, each with the leaf Products that carry it. Only bought
 * leaves count: a Product's allergens describe its bought form, not whatever makes it.
 * @experimental
 */
export function allergens(
  exp: Expansion,
  lib: Library,
  include: (path: string) => boolean = () => true,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (product: string) => {
    for (const a of lineage(lib, product).flatMap((p) => lib.products.get(p)?.allergens ?? [])) {
      const list = out.get(a) ?? [];
      if (!list.includes(product)) list.push(product);
      out.set(a, list);
    }
  };
  for (const n of exp.nodes) {
    if (!include(n.path)) continue;
    const node = n.node;
    if (node.kind === "input" && !n.boundFrom) add(n.product ?? node.product);
    else if (node.kind === "use" && (n.bought || n.unresolved)) add(node.product);
    else if (node.kind === "choice" && n.option !== undefined) {
      const opt = node.options[n.option]!;
      if (opt.product) add(opt.product);
      if (!("select" in opt)) for (const i of opt.inputs ?? []) add(i.product);
    }
  }
  return new Map([...out.entries()].sort(([a], [b]) => compareCodeUnits(a, b)).map(([a, ps]) => [a, ps.sort()]));
}

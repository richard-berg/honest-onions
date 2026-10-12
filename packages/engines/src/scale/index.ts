import {
  type MeasureKey,
  type Quantity,
  type Rational,
  ZERO,
  add,
  cmp,
  displayQuantity,
  displayRational,
  div,
  isNamedUnit,
  parseQuantity,
  rat,
  scaleQuantity,
  termToBase,
  unitDef,
} from "@honestonions/recipe-schema";
import type { Expansion, XNode } from "../core/expand.ts";

export interface ShoppingLine {
  readonly product: string;
  /** One display string per measure (volume, mass, count, named unit) that could not be combined. */
  readonly totals: readonly string[];
  readonly parts: readonly { path: string; qty: string }[];
  readonly unquantified: readonly { path: string; text: string }[];
}

export interface ShoppingList {
  readonly lines: readonly ShoppingLine[];
  readonly optional: readonly { path: string; product?: string; text?: string }[];
}

interface Acc {
  base: Rational;
  hiBase: Rational;
  /** Unit of the largest contribution; the total is shown in it. */
  unit?: string;
  biggest: Rational;
  approx: boolean;
}

/** Combined list of everything to buy: leaf inputs and chosen options, excluding utility and parent-fed inputs. */
export function shoppingList(exp: Expansion): ShoppingList {
  const groups = new Map<string, { acc: Map<MeasureKey, Acc>; parts: { path: string; qty: string }[]; unq: { path: string; text: string }[] }>();
  const add1 = (product: string, path: string, q: Quantity | undefined, text?: string) => {
    const g = groups.get(product) ?? { acc: new Map<MeasureKey, Acc>(), parts: [] as { path: string; qty: string }[], unq: [] as { path: string; text: string }[] };
    groups.set(product, g);
    if (!q) {
      g.unq.push({ path, text: text ?? "to taste" });
      return;
    }
    g.parts.push({ path, qty: displayQuantity(q) });
    for (const t of q.terms) {
      const b = termToBase(t);
      if (!b) continue;
      const a = g.acc.get(b.key) ?? { base: ZERO, hiBase: ZERO, biggest: ZERO, approx: false };
      a.base = add(a.base, b.lo);
      a.hiBase = add(a.hiBase, b.hi ?? b.lo);
      a.approx ||= t.approx;
      if (cmp(b.lo, a.biggest) > 0) {
        a.biggest = b.lo;
        if (t.unit) a.unit = t.unit;
      }
      g.acc.set(b.key, a);
    }
  };
  const optional: { path: string; product?: string; text?: string }[] = [];
  for (const n of exp.nodes) visitNode(n, add1);
  for (const d of exp.dropped) {
    if (d.reason !== "optional") continue;
    if (d.node.kind === "choice") {
      const opt = d.node.options[d.node.default];
      optional.push({ path: d.path, ...(opt?.product ? { product: opt.product } : {}), ...(opt?.qty_text ? { text: opt.qty_text } : {}) });
    } else if (d.node.kind === "input") optional.push({ path: d.path, product: d.node.product });
  }
  const lines = [...groups.entries()]
    .map(([product, g]) => ({ product, totals: [...g.acc.entries()].map(([key, a]) => showTotal(key, a)), parts: g.parts, unquantified: g.unq }))
    .sort((a, b) => a.product.localeCompare(b.product));
  return { lines, optional };
}

function visitNode(n: XNode, add1: (product: string, path: string, q: Quantity | undefined, text?: string) => void): void {
  const node = n.node;
  if (node.kind === "input") {
    if (node.utility || n.boundFrom) return;
    add1(n.product ?? node.product, n.path, n.qty);
  } else if (node.kind === "use" && n.unresolved) {
    add1(node.product, n.path, n.qty);
  } else if (node.kind === "choice" && n.option) {
    const opt = node.options[n.option]!;
    if (opt.inputs) {
      for (const i of opt.inputs) {
        if (i.utility) continue;
        add1(i.product, `${n.path}:${n.option}`, scaleQuantity(parseQuantity(i.qty), n.factor));
      }
    } else if (opt.product) add1(opt.product, `${n.path}:${n.option}`, n.qty, opt.qty_text);
  }
}

function showTotal(_key: MeasureKey, a: Acc): string {
  const unit = a.unit;
  const prefix = a.approx ? "about " : "";
  if (!unit || isNamedUnit(unit)) {
    const name = unit ? unit.slice(1, -1) : "";
    return `${prefix}${niceAmount(a.base, a.hiBase)}${name ? " " + name : ""}`;
  }
  const def = unitDef(unit)!;
  const lo = div(a.base, def.toBase!);
  const hi = div(a.hiBase, def.toBase!);
  return `${prefix}${niceAmount(lo, hi)} ${cmp(hi, rat(1)) > 0 ? def.plural : def.singular}`;
}

function niceAmount(lo: Rational, hi: Rational): string {
  const one = (r: Rational) => {
    if ([1n, 2n, 3n, 4n, 8n].includes(r.d)) return displayRational(r);
    const eighths = rat((r.n * 8n + r.d / 2n) / r.d, 8n);
    return `~${displayRational(eighths)}`;
  };
  return cmp(lo, hi) === 0 ? one(lo) : `${one(lo)}–${one(hi)}`;
}

import {
  type MeasureKey,
  type Quantity,
  type Rational,
  type Term,
  ZERO,
  add,
  ceil,
  cmp,
  convertQuantity,
  displayQuantity,
  displayRational,
  displayScale,
  div,
  isNamedUnit,
  measureKey,
  mul,
  parseQuantity,
  pluralizeNamed,
  rat,
  roundKitchen,
  quantityRatio,
  scaleQuantity,
  sub,
  termToBase,
  unitDef,
} from "@honestonions/recipe-schema";
import type { Expansion, XNode } from "../core/expand.ts";
import { shownQuantity } from "../core/amounts.ts";
import { type Library, conversionsOf } from "../core/library.ts";
import { compareCodeUnits } from "../core/order.ts";

/** @experimental */
export interface ShoppingLine {
  readonly product: string;
  /** One display string per measure (volume, mass, count, named unit) that could not be combined. */
  readonly totals: readonly string[];
  readonly parts: readonly { path: string; qty: string }[];
  readonly unquantified: readonly { path: string; text: string }[];
}

/** @experimental */
export interface ShoppingList {
  readonly lines: readonly ShoppingLine[];
  readonly optional: readonly { path: string; product?: string; text?: string }[];
}

/** @experimental */
export interface RoundPanSet {
  readonly shape: "round";
  readonly count: string;
  readonly diameter: string;
}

/** @experimental */
export interface PanAreaScale {
  /** The exact ingredient-scale factor that preserves batter depth in the target pans (internal; never shown as is). */
  readonly factor: Rational;
  /** For the cook, when the requested scale changes batter depth: scale the batter by the area instead ("down about 15%"). The cook confirms. */
  readonly suggestion?: string;
  /** Present when the requested scale changes batter depth and may change bake time. */
  readonly warning?: string;
}

/**
 * Suggests a scale from round-pan area (G8 v1: advisory, the cook confirms); it never changes the selected pans or bake time.
 * @experimental
 */
export function panAreaScale(source: RoundPanSet, target: RoundPanSet, requestedScale: string): PanAreaScale {
  const panCount = (count: string) => {
    if (!/^[1-9]\d*$/.test(count)) throw new Error(`pan count must be a positive integer: ${count}`);
    return BigInt(count);
  };
  const diameterRatio = quantityRatio(parseQuantity(target.diameter), parseQuantity(source.diameter));
  if (!diameterRatio || cmp(diameterRatio, ZERO) <= 0) throw new Error("pan diameters must be positive and comparable");
  const requested = quantityRatio(parseQuantity(requestedScale), parseQuantity("1"));
  if (!requested || cmp(requested, ZERO) <= 0)
    throw new Error(`requested scale must be a positive dimensionless quantity: ${requestedScale}`);

  const factor = mul(rat(panCount(target.count), panCount(source.count)), mul(diameterRatio, diameterRatio));
  const size = (d: string) => {
    const t = parseQuantity(d).terms[0]!;
    return t.unit === "[in_i]" && !t.hi ? `${displayRational(t.lo)}-inch` : displayQuantity(parseQuantity(d));
  };
  const pans = (p: RoundPanSet) => `${p.count} ${size(p.diameter)} round pan${p.count === "1" ? "" : "s"}`;
  return cmp(requested, factor) === 0
    ? { factor }
    : {
        factor,
        suggestion: `scale the batter ${displayScale(factor)} for ${pans(target)}`,
        warning: `the batter scale (${displayScale(requested)}) doesn't match ${pans(target)} (they'd want ${displayScale(factor)}); batter depth will change and bake time needs reassessment. The selected pans are kept.`,
      };
}

interface Acc {
  base: Rational;
  hiBase: Rational;
  /** Unit of the largest contribution; the total is shown in it. */
  unit?: string;
  biggest: Rational;
  approx: boolean;
}

/**
 * Combined list of everything to buy: leaf inputs and chosen options, excluding utility and parent-fed inputs.
 * With a library, one Product's amounts in different dimensions merge through its conversion facts.
 * @experimental
 */
export function shoppingList(exp: Expansion, lib?: Library): ShoppingList {
  const groups = new Map<
    string,
    { terms: Term[]; parts: { path: string; qty: string }[]; unq: { path: string; text: string }[] }
  >();
  const shown = (product: string, q: Quantity) => (lib ? shownQuantity(lib, product, q) : q);
  const add1 = (product: string, path: string, q: Quantity | undefined, text?: string) => {
    const g = groups.get(product) ?? {
      terms: [] as Term[],
      parts: [] as { path: string; qty: string }[],
      unq: [] as { path: string; text: string }[],
    };
    groups.set(product, g);
    if (!q) {
      g.unq.push({ path, text: text ?? "to taste" });
      return;
    }
    g.parts.push({ path, qty: displayQuantity(shown(product, q)) });
    g.terms.push(...q.terms);
  };
  const optional: { path: string; product?: string; text?: string }[] = [];
  for (const n of exp.nodes) visitNode(n, add1);
  for (const d of exp.dropped) {
    if (d.reason !== "optional") continue;
    if (d.node.kind === "choice") {
      const opt = d.node.options[d.node.default];
      optional.push({
        path: d.path,
        ...(opt?.product ? { product: opt.product } : {}),
        ...(opt && "qty_text" in opt && opt.qty_text ? { text: opt.qty_text } : {}),
      });
    } else if (d.node.kind === "input" || d.node.kind === "use")
      optional.push({ path: d.path, product: d.node.product });
  }
  const lines = [...groups.entries()]
    .map(([product, g]) => {
      const facts = lib ? conversionsOf(lib, product) : [];
      const terms = lib ? merged(g.terms, facts) : g.terms;
      const bought = lib && inPurchaseUnits(terms, lib.products.get(product)?.purchase_units ?? [], facts);
      // A pinch total big enough to measure is shown in the measure, like each part.
      const sum = [...accumulate(terms).values()].map((a) => {
        if (a.unit !== "{pinch}") return a;
        const [t] = shown(product, { terms: [{ approx: a.approx, lo: a.base, hi: a.hiBase, unit: a.unit }] }).terms;
        const [measured] = t && t.unit !== a.unit ? accumulate([t]).values() : [];
        return measured ?? a;
      });
      const totals = bought ? [bought] : sum.map((a) => showTotal(a));
      return { product, totals, parts: g.parts, unquantified: g.unq };
    })
    .sort((a, b) => compareCodeUnits(a.product, b.product));
  return { lines, optional };
}

type Facts = Parameters<typeof convertQuantity>[2];

/** The total in the biggest purchase unit that wastes at most one of the smallest (6 sticks, not 2 lb, for 5½ sticks). */
function inPurchaseUnits(terms: readonly Term[], units: readonly string[], facts: Facts): string | undefined {
  const totals: { unit: string; lo: Rational; hi: Rational; approx: boolean }[] = [];
  for (const unit of units) {
    let lo = ZERO,
      hi = ZERO,
      approx = false;
    for (const t of terms) {
      const c = convertQuantity({ terms: [t] }, { terms: [{ approx: false, lo: rat(1), unit }] }, facts)?.terms[0];
      // The waste rule measures against the smallest purchase unit, so one the need can't reach
      // means no purchase unit can be picked: the list keeps the amounts as written.
      if (!c) return undefined;
      [lo, hi, approx] = [add(lo, c.lo), add(hi, c.hi ?? c.lo), approx || c.approx];
    }
    if (cmp(hi, ZERO) > 0) totals.push({ unit, lo, hi, approx });
  }
  if (!totals.length) return undefined;
  // More of a unit means a smaller unit; the most is the smallest.
  totals.sort((a, b) => cmp(a.hi, b.hi));
  const smallest = totals[totals.length - 1]!;
  const pick = totals.find((t) => cmp(mul(sub(ceil(t.hi), t.hi), div(smallest.hi, t.hi)), rat(1)) <= 0) ?? smallest;
  return formatBuy(pick.unit, pick.lo, pick.hi, pick.approx);
}

function accumulate(terms: readonly Term[]): Map<MeasureKey, Acc> {
  const acc = new Map<MeasureKey, Acc>();
  for (const t of terms) {
    const b = termToBase(t);
    if (!b) continue;
    const a = acc.get(b.key) ?? { base: ZERO, hiBase: ZERO, biggest: ZERO, approx: false };
    a.base = add(a.base, b.lo);
    a.hiBase = add(a.hiBase, b.hi ?? b.lo);
    a.approx ||= t.approx;
    if (cmp(b.lo, a.biggest) > 0) {
      a.biggest = b.lo;
      if (t.unit) a.unit = t.unit;
    }
    acc.set(b.key, a);
  }
  return acc;
}

/** Re-expresses every term in one measure, if the Product's facts allow; the measure with the most contributions wins. */
function merged(terms: readonly Term[], facts: Facts): readonly Term[] {
  const keys = [...new Set(terms.map(measureKey))];
  if (keys.length < 2 || !facts.length) return terms;
  const count = (k: MeasureKey) => terms.filter((t) => measureKey(t) === k).length;
  for (const key of [...keys].sort((a, b) => count(b) - count(a))) {
    const like = { terms: [terms.find((t) => measureKey(t) === key)!] };
    const out = terms.map((t) => (measureKey(t) === key ? t : convertQuantity({ terms: [t] }, like, facts)?.terms[0]));
    if (out.every((t) => t !== undefined)) return out;
  }
  return terms;
}

function visitNode(
  n: XNode,
  add1: (product: string, path: string, q: Quantity | undefined, text?: string) => void,
): void {
  const node = n.node;
  if (node.kind === "input") {
    if (node.utility || n.boundFrom) return;
    add1(n.product ?? node.product, n.path, n.qty);
  } else if (node.kind === "use" && (n.bought || n.unresolved)) {
    add1(node.product, n.path, n.qty);
  } else if (node.kind === "choice" && n.option) {
    const opt = node.options[n.option]!;
    if ("select" in opt) return;
    if (opt.inputs) {
      for (const i of opt.inputs) {
        if (i.utility) continue;
        add1(i.product, `${n.path}:${n.option}`, scaleQuantity(parseQuantity(i.qty), n.factor));
      }
    } else if (opt.product) add1(opt.product, `${n.path}:${n.option}`, n.qty, opt.qty_text);
  }
}

function showTotal(a: Acc): string {
  const def = a.unit && !isNamedUnit(a.unit) ? unitDef(a.unit) : undefined;
  const per = def ? def.toBase! : rat(1);
  return formatBuy(a.unit, div(a.base, per), div(a.hiBase, per), a.approx);
}

/** Buy enough: round the top of any range up to a whole unit; keep the exact need alongside. */
function formatBuy(unit: string | undefined, lo: Rational, exact: Rational, approx: boolean): string {
  const def = unit && !isNamedUnit(unit) ? unitDef(unit) : undefined;
  const buy = ceil(exact);
  const name = def
    ? cmp(buy, rat(1)) > 0
      ? def.plural
      : def.singular
    : unit
      ? cmp(buy, rat(1)) > 0
        ? pluralizeNamed(unit.slice(1, -1))
        : unit.slice(1, -1)
      : "";
  const show = (r: Rational) => displayRational(approx ? roundKitchen(r) : r);
  const need = cmp(lo, exact) === 0 ? show(exact) : `${show(lo)}–${show(exact)}`;
  const note = cmp(buy, exact) === 0 && cmp(lo, exact) === 0 ? "" : ` (need ${approx ? "about " : ""}${need})`;
  return `${displayRational(buy)}${name ? " " + name : ""}${note}`;
}

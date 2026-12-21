import {
  type Quantity,
  type Rational,
  type Term,
  ONE,
  add,
  ceil,
  cmp,
  convertQuantity,
  displayQuantity,
  div,
  mul,
  parseQuantity,
  rat,
  sub,
} from "@honestonions/recipe-schema";
import { type Library, conversionsOf, lineage } from "./library.ts";

/**
 * The count a Product's inputs round to ("1 {egg}"): its own, or the nearest ancestor's.
 * @experimental
 */
export function roundToOf(lib: Library, id: string): Quantity | undefined {
  for (const p of lineage(lib, id)) {
    const r = lib.products.get(p)?.round_to;
    if (r) return parseQuantity(r);
  }
  return undefined;
}

/**
 * An input's amount as the cook uses it: the nearest multiple of the Product's `round_to`, ties up,
 * never below one multiple. Amounts in other units, and Products without `round_to`, are returned as is.
 * @experimental
 */
export function roundToCount(lib: Library, product: string, q: Quantity): Quantity {
  const step = roundToOf(lib, product)?.terms[0];
  const [t] = q.terms;
  if (!step || !t || q.terms.length !== 1 || t.unit !== step.unit) return q;
  const nearest = (r: Rational): Rational => {
    // floor(r / step + ½)
    const x = add(div(r, step.lo), rat(1, 2));
    const up = ceil(x);
    const n = cmp(up, x) === 0 ? up : sub(up, ONE);
    return mul(cmp(n, ONE) < 0 ? ONE : n, step.lo);
  };
  const lo = nearest(t.lo);
  const hi = t.hi && nearest(t.hi);
  const range = hi && cmp(hi, lo) !== 0 ? hi : undefined;
  if (cmp(lo, t.lo) === 0 && (t.hi === undefined || (range !== undefined && cmp(range, t.hi) === 0))) return q;
  const rounded: Term = {
    approx: false,
    lo,
    ...(range ? { hi: range } : {}),
    ...(t.unit ? { unit: t.unit } : {}),
    ...(t.bound ? { bound: t.bound } : {}),
  };
  return { terms: [rounded] };
}

/** Pinches from this much up read as a measure (domain model › Quantities, units, and scaling). */
const PINCH_THRESHOLD = rat(1, 4);
const PINCH = "{pinch}";

/**
 * An amount of a Product as a cook reads it: pinches that reach ¼ tsp through the Product's facts
 * become teaspoons ("about ½ tsp"), and less than one pinch reads "1 pinch". Display only: stored and
 * expanded amounts stay exact. A Product with no pinch fact stays as written.
 * @experimental
 */
export function shownQuantity(lib: Library, product: string, q: Quantity): Quantity {
  const t = q.terms[0];
  if (!t || q.terms.length !== 1 || t.unit !== PINCH) return q;
  const tsp = convertQuantity(q, parseQuantity("1 [tsp_us]"), conversionsOf(lib, product))?.terms[0];
  if (!tsp) return q;
  if (cmp(tsp.hi ?? tsp.lo, PINCH_THRESHOLD) >= 0) return { terms: [{ ...tsp, approx: true }] };
  if (cmp(t.hi ?? t.lo, ONE) < 0) return parseQuantity(`1 ${PINCH}`);
  return q;
}

/**
 * {@link shownQuantity} as text.
 * @experimental
 */
export function displayAmount(lib: Library, product: string | undefined, q: Quantity): string {
  return displayQuantity(product === undefined ? q : shownQuantity(lib, product, q));
}

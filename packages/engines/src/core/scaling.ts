import { type Quantity, type Rational, scaleQuantity } from "@honestonions/recipe-schema";

/**
 * How an amount follows the recipe's demand. Only an edge can be a share of its source.
 * @experimental
 */
export type Scaling = "linear" | "fixed" | "edge";

/**
 * An amount at the recipe's scale, carrying the demand's approximation unless the amount stays fixed.
 * @experimental
 */
export function scaled(q: Quantity, factor: Rational, approx: boolean, scaling: Scaling = "linear"): Quantity {
  if (scaling === "fixed" || (scaling === "edge" && q.terms.every((t) => t.unit === "%"))) return q;
  const s = scaleQuantity(q, factor);
  return approx ? { terms: s.terms.map((t) => ({ ...t, approx: true })) } : s;
}

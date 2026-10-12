import { type Rational, add, cmp, displayRational, div, formatRational, mul, parseRational } from "./rational.ts";
import { type Dimension, isNamedUnit, unitDef } from "./units.ts";

/**
 * Canonical quantity grammar (domain model, "Units"):
 *   quantity := term (" + " term)*
 *   term     := ["~"] [">=" | "<="] num ["-" num] [" " unit]
 *   num      := reduced rational, "3" or "3/2"
 *   unit     := UCUM code ("[cup_us]", "g", "min") | named unit ("{clove}")
 */
export interface Term {
  readonly approx: boolean;
  readonly bound?: ">=" | "<=";
  readonly lo: Rational;
  readonly hi?: Rational;
  readonly unit?: string;
}

export interface Quantity {
  readonly terms: readonly Term[];
}

export class QuantityError extends SyntaxError {}

const TERM = /^(~)?(>=|<=)?(\d+(?:\/\d+)?)(?:-(\d+(?:\/\d+)?))?(?: (\S+))?$/;

export function parseQuantity(s: string): Quantity {
  const terms = s.split(" + ").map((part) => {
    const m = TERM.exec(part);
    if (!m) throw new QuantityError(`bad quantity ${JSON.stringify(s)}`);
    const [, approx, bound, lo, hi, unit] = m;
    if (unit !== undefined && !unitDef(unit) && !isNamedUnit(unit)) {
      throw new QuantityError(`unknown unit ${JSON.stringify(unit)} in ${JSON.stringify(s)}`);
    }
    let loR: Rational, hiR: Rational | undefined;
    try {
      loR = parseRational(lo!);
      hiR = hi === undefined ? undefined : parseRational(hi);
    } catch (e) {
      throw new QuantityError(`${(e as Error).message} in ${JSON.stringify(s)}`);
    }
    if (hiR && cmp(hiR, loR) <= 0) throw new QuantityError(`empty range in ${JSON.stringify(s)}`);
    if (bound && hiR) throw new QuantityError(`bound with range in ${JSON.stringify(s)}`);
    const term: Term = {
      approx: approx === "~",
      ...(bound ? { bound: bound as ">=" | "<=" } : {}),
      lo: loR,
      ...(hiR ? { hi: hiR } : {}),
      ...(unit ? { unit } : {}),
    };
    return term;
  });
  return { terms };
}

export function formatQuantity(q: Quantity): string {
  return q.terms
    .map((t) => {
      let s = (t.approx ? "~" : "") + (t.bound ?? "") + formatRational(t.lo);
      if (t.hi) s += "-" + formatRational(t.hi);
      return t.unit ? `${s} ${t.unit}` : s;
    })
    .join(" + ");
}

export function isCanonicalQuantity(s: string): boolean {
  try {
    return formatQuantity(parseQuantity(s)) === s;
  } catch {
    return false;
  }
}

export function scaleQuantity(q: Quantity, factor: Rational): Quantity {
  return {
    terms: q.terms.map((t) => ({ ...t, lo: mul(t.lo, factor), ...(t.hi ? { hi: mul(t.hi, factor) } : {}) })),
  };
}

export type MeasureKey = Dimension | `named:${string}`;

export function measureKey(t: Term): MeasureKey {
  if (!t.unit) return "count";
  if (isNamedUnit(t.unit)) return `named:${t.unit}`;
  return unitDef(t.unit)!.dimension;
}

/** Converts a term to its dimension's base unit; undefined for affine scales (temperature). */
export function termToBase(t: Term): { key: MeasureKey; lo: Rational; hi?: Rational } | undefined {
  const def = t.unit && !isNamedUnit(t.unit) ? unitDef(t.unit) : undefined;
  if (def && !def.toBase) return undefined;
  const f = def?.toBase;
  const conv = (r: Rational) => (f ? mul(r, f) : r);
  return { key: measureKey(t), lo: conv(t.lo), ...(t.hi ? { hi: conv(t.hi) } : {}) };
}

/** Compares single-term point quantities of one dimension; undefined if not comparable. */
export function compareQuantities(a: Quantity, b: Quantity): number | undefined {
  const [ta, tb] = [a.terms, b.terms];
  if (ta.length !== 1 || tb.length !== 1) return undefined;
  const [x, y] = [termToBase(ta[0]!), termToBase(tb[0]!)];
  if (!x || !y || x.key !== y.key) return undefined;
  return cmp(x.lo, y.lo);
}

/** a / b for single-term point quantities of one dimension; undefined if not comparable. */
export function quantityRatio(a: Quantity, b: Quantity): Rational | undefined {
  const [ta, tb] = [a.terms, b.terms];
  if (ta.length !== 1 || tb.length !== 1) return undefined;
  const [x, y] = [termToBase(ta[0]!), termToBase(tb[0]!)];
  if (!x || !y || x.key !== y.key || y.lo.n === 0n) return undefined;
  return div(x.lo, y.lo);
}

/** Sum of all terms in base units, per measure key. */
export function quantityToBase(q: Quantity): Map<MeasureKey, Rational> {
  const out = new Map<MeasureKey, Rational>();
  for (const t of q.terms) {
    const b = termToBase(t);
    if (!b) continue;
    out.set(b.key, out.has(b.key) ? add(out.get(b.key)!, b.lo) : b.lo);
  }
  return out;
}

/** English plural for a named unit: pinch -> pinches, serving -> servings. */
export function pluralizeNamed(name: string): string {
  if (/(s|sh|ch|x|z)$/.test(name)) return name + "es";
  if (/[^aeiou]y$/.test(name)) return name.slice(0, -1) + "ies";
  return name + "s";
}

/** Merges a compound point quantity of one dimension into a single term in its largest unit. */
function collapse(q: Quantity): Quantity {
  if (q.terms.length < 2 || q.terms.some((t) => t.hi || t.bound || !t.unit)) return q;
  const based = q.terms.map((t) => ({ t, b: termToBase(t) }));
  const key = based[0]!.b?.key;
  if (!key || based.some(({ b }) => !b || b.key !== key)) return q;
  const total = based.reduce((s, { b }) => add(s, b!.lo), { n: 0n, d: 1n });
  const largest = based.reduce((x, y) => (cmp(unitDef(y.t.unit!)?.toBase ?? y.b!.lo, unitDef(x.t.unit!)?.toBase ?? x.b!.lo) > 0 ? y : x)).t;
  const def = unitDef(largest.unit!);
  if (!def?.toBase) return q;
  return { terms: [{ approx: q.terms.some((t) => t.approx), lo: div(total, def.toBase), unit: largest.unit! }] };
}

export function displayQuantity(q: Quantity): string {
  return collapse(q).terms
    .map((t) => {
      const big = t.hi ?? t.lo;
      const many = cmp(big, { n: 1n, d: 1n }) > 0;
      let n = displayRational(t.lo) + (t.hi ? `–${displayRational(t.hi)}` : "");
      if (t.unit) {
        const def = unitDef(t.unit);
        const named = t.unit.slice(1, -1);
        const name = def ? (many ? def.plural : def.singular) : many ? pluralizeNamed(named) : named;
        n = name === "%" || name.startsWith("°") ? `${n}${name === "%" ? "%" : " " + name}` : `${n} ${name}`;
      }
      const prefix = (t.approx ? "about " : "") + (t.bound === ">=" ? "at least " : t.bound === "<=" ? "at most " : "");
      return prefix + n;
    })
    .join(" + ");
}

/** Equipment counts: "1 per {serving}". */
export function parsePer(s: string): { count: Rational; per: string } | undefined {
  const m = /^(\d+(?:\/\d+)?) per (\{[a-z][a-z0-9-]*\})$/.exec(s);
  return m ? { count: parseRational(m[1]!), per: m[2]! } : undefined;
}

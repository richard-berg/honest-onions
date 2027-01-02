import {
  type Rational,
  ONE,
  add,
  cmp,
  displayRational,
  div,
  formatRational,
  isKitchen,
  mul,
  neg,
  parseRational,
  roundKitchen,
} from "./rational.ts";
import { type Dimension, UNITS, isNamedUnit, unitDef } from "./units.ts";

/**
 * Canonical quantity grammar (domain model, "Units"):
 *   quantity := term (" + " term)*
 *   term     := ["~"] [">=" | "<="] num ["-" num] [" " unit]
 *   num      := reduced rational, "3" or "3/2"; a temperature may be negative, "-18"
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

// The range separator is the first "-" after a number, so "-18--15 Cel" reads as -18 to -15.
const TERM = /^(~)?(>=|<=)?(-?\d+(?:\/\d+)?)(?:-(-?\d+(?:\/\d+)?))?(?: (\S+))?$/;

/** A canonical rational with an optional minus sign; "-0" isn't canonical. */
function parseSigned(s: string): Rational {
  if (!s.startsWith("-")) return parseRational(s);
  const r = parseRational(s.slice(1));
  if (r.n === 0n) throw new SyntaxError(`not a canonical number: ${JSON.stringify(s)}`);
  return neg(r);
}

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
      loR = parseSigned(lo!);
      hiR = hi === undefined ? undefined : parseSigned(hi);
    } catch (e) {
      throw new QuantityError(`${(e as Error).message} in ${JSON.stringify(s)}`);
    }
    // Amounts are never negative (taking food away is an edge or a discard); only a temperature scale goes below zero.
    if ((loR.n < 0n || (hiR && hiR.n < 0n)) && (unit === undefined || unitDef(unit)?.dimension !== "temperature")) {
      throw new QuantityError(`only a temperature may be negative: ${JSON.stringify(s)}`);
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

/** A Product conversion fact: `qty` of the Product weighs or measures `equals`. */
export interface Conversion {
  readonly qty: string;
  readonly equals: string;
}

/** One Product fact read both ways: the base-value ratio between the two measures it names. */
interface FactStep {
  readonly from: MeasureKey;
  readonly to: MeasureKey;
  readonly ratio: Rational | undefined;
}

/** Every Product fact as a ratio between its two measures, in the order given. */
function factSteps(facts: readonly Conversion[], acceptFact?: (fact: Conversion) => boolean): FactStep[] {
  const out: FactStep[] = [];
  for (const f of facts) {
    const [a, b] = [termToBase(parseQuantity(f.qty).terms[0]!), termToBase(parseQuantity(f.equals).terms[0]!)];
    if (!a || !b || a.key === b.key) continue;
    // Keep a rejected fact in order so a less specific one cannot silently replace it.
    const accepted = !acceptFact || acceptFact(f);
    if (accepted && (a.lo.n === 0n || b.lo.n === 0n)) continue;
    out.push(
      { from: a.key, to: b.key, ratio: accepted ? div(b.lo, a.lo) : undefined },
      { from: b.key, to: a.key, ratio: accepted ? div(a.lo, b.lo) : undefined },
    );
  }
  return out;
}

/**
 * How many base units of `to` one base unit of `from` is: one within a measure, a direct fact if
 * there is one, else two facts chained through the single measure they share (never three).
 */
function conversionFactor(
  from: MeasureKey,
  to: MeasureKey,
  facts: readonly Conversion[],
  acceptFact?: (fact: Conversion) => boolean,
): Rational | undefined {
  if (from === to) return ONE;
  const steps = factSteps(facts, acceptFact);
  const direct = steps.find((s) => s.from === from && s.to === to);
  if (direct) return direct.ratio;
  for (const first of steps) {
    if (first.from !== from) continue;
    const second = steps.find((s) => s.from === first.to && s.to === to);
    if (second) {
      if (!first.ratio || !second.ratio) return undefined;
      return mul(first.ratio, second.ratio);
    }
  }
  return undefined;
}

/**
 * Re-expresses a single-term quantity in the unit of `like`. Across dimensions it goes only
 * through the given Product facts, and the result is marked approximate. A direct fact wins; with
 * none, two facts chain through their shared measure (`1 {pat}` = 5 g, `1 {stick}` = 100 g).
 * A caller can reject a chosen fact without falling back to one of lower priority.
 */
export function convertQuantity(
  q: Quantity,
  like: Quantity,
  facts: readonly Conversion[],
  acceptFact?: (fact: Conversion) => boolean,
): Quantity | undefined {
  if (q.terms.length !== 1 || like.terms.length !== 1) return undefined;
  const [t, target] = [q.terms[0]!, like.terms[0]!];
  const [from, to] = [termToBase(t), termToBase(target)];
  if (!from || !to) return undefined;
  const perBase = conversionFactor(from.key, to.key, facts, acceptFact);
  if (!perBase) return undefined;
  const unitBase = target.unit && !isNamedUnit(target.unit) ? unitDef(target.unit)!.toBase! : ONE;
  const conv = (r: Rational) => div(mul(r, perBase), unitBase);
  const term: Term = {
    approx: t.approx || from.key !== to.key,
    ...(t.bound ? { bound: t.bound } : {}),
    lo: conv(from.lo),
    ...(from.hi ? { hi: conv(from.hi) } : {}),
    ...(target.unit ? { unit: target.unit } : {}),
  };
  return { terms: [term] };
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
  const largest = based.reduce((x, y) =>
    cmp(unitDef(y.t.unit!)?.toBase ?? y.b!.lo, unitDef(x.t.unit!)?.toBase ?? x.b!.lo) > 0 ? y : x,
  ).t;
  const def = unitDef(largest.unit!);
  if (!def?.toBase) return q;
  return { terms: [{ approx: q.terms.some((t) => t.approx), lo: div(total, def.toBase), unit: largest.unit! }] };
}

export function displayQuantity(q: Quantity): string {
  return collapse(q)
    .terms.map((raw) => {
      // A value only a computer could measure (27/32 cup) is shown rounded, as "about".
      const rough = raw.approx || !isKitchen(raw.lo) || (raw.hi !== undefined && !isKitchen(raw.hi));
      const t = rough
        ? { ...raw, approx: true, lo: roundKitchen(raw.lo), ...(raw.hi ? { hi: roundKitchen(raw.hi) } : {}) }
        : raw;
      const big = t.hi ?? t.lo;
      const many = cmp(big, { n: 1n, d: 1n }) > 0;
      // "−18 to −15 °C": a dash beside a negative number would read as a minus.
      let n = displayRational(t.lo) + (t.hi ? (t.lo.n < 0n || t.hi.n < 0n ? " to " : "–") + displayRational(t.hi) : "");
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
  if (!m) return undefined;
  try {
    return { count: parseRational(m[1]!), per: m[2]! };
  } catch {
    return undefined;
  }
}

/** An amount per unit of a param: "1 [cup_us] per {guest}". */
export function parseRate(s: string): { qty: Quantity; per: string } | undefined {
  const m = /^(.+) per (\{[a-z][a-z0-9-]*\})$/.exec(s);
  if (!m) return undefined;
  try {
    return { qty: parseQuantity(m[1]!), per: m[2]! };
  } catch {
    return undefined;
  }
}

export function isCanonicalRate(s: string): boolean {
  const r = parseRate(s);
  return r !== undefined && `${formatQuantity(r.qty)} per ${r.per}` === s;
}

// ---- The grammar's shape as regular expressions, for the published JSON Schema ----
// A regex can't check that a fraction is reduced or that a range's top is above its bottom;
// `isCanonicalQuantity()` stays the definition, and these only mirror its shape.

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const codes = (include: (dimension: Dimension) => boolean) =>
  [...UNITS.values()]
    .filter((u) => include(u.dimension))
    .map((u) => escapeRegExp(u.code))
    .join("|");
const NAMED_SRC = String.raw`\{[a-z][a-z0-9-]*\}`;
/** A canonical non-negative number: "0", "3", "3/2"; never "0/2" or "4/1". */
const NUM_SRC = String.raw`(?:0|[1-9][0-9]*(?:/(?:[2-9]|[1-9][0-9]+))?)`;
/** A temperature's number may be negative: "-18", "-3/2"; never "-0". */
const SIGNED_SRC = String.raw`(?:0|-?[1-9][0-9]*(?:/(?:[2-9]|[1-9][0-9]+))?)`;
const OTHER_CODES = codes((d) => d !== "temperature");
const TEMPERATURE_CODES = codes((d) => d === "temperature");
const BATCH_CODES = codes((d) => d === "mass" || d === "volume" || d === "length" || d === "count");
const OTHER_UNIT_SRC = `(?:${OTHER_CODES}|${NAMED_SRC})`;
const TEMPERATURE_UNIT_SRC = `(?:${TEMPERATURE_CODES})`;
const UNSIGNED_TERM = `~?(?:(?:>=|<=)${NUM_SRC}|${NUM_SRC}(?:-${NUM_SRC})?)`;
const TERM_SRC =
  `(?:${UNSIGNED_TERM}(?: ${OTHER_UNIT_SRC})?` +
  `|~?(?:(?:>=|<=)${SIGNED_SRC}|${SIGNED_SRC}(?:-${SIGNED_SRC})?) ${TEMPERATURE_UNIT_SRC})`;
const QUANTITY_SRC = `${TERM_SRC}(?: \\+ ${TERM_SRC})*`;

/** One purchasable amount per batch, including bare counts and named units. */
export const BATCH_QUANTITY_PATTERN = `^${UNSIGNED_TERM}(?: (?:${BATCH_CODES}|${NAMED_SRC}))?$`;
/** A single quantity term, including its optional range, bound or approximation. */
export const TERM_PATTERN = `^${TERM_SRC}$`;
/** The shape of a canonical quantity ("1/2 [cup_us]", "-18--15 Cel"), anchored. Looser than `isCanonicalQuantity()`: it accepts unreduced fractions ("2/4") and backward ranges ("3-2"). */
export const QUANTITY_PATTERN = `^${QUANTITY_SRC}$`;
/** A canonical quantity or rate ("1 [cup_us] per {guest}"), anchored; as loose as `QUANTITY_PATTERN`. */
export const AMOUNT_PATTERN = `^${QUANTITY_SRC}(?: per ${NAMED_SRC})?$`;
/** An equipment count: "1 per {serving}", or a canonical quantity; anchored. */
export const EQUIPMENT_COUNT_PATTERN = `^(?:${NUM_SRC} per ${NAMED_SRC}|${QUANTITY_SRC})$`;
/** A UCUM code from the unit table, or a named unit ("{stick}"); anchored. */
export const UNIT_PATTERN = `^(?:${OTHER_CODES}|${TEMPERATURE_CODES}|${NAMED_SRC})$`;

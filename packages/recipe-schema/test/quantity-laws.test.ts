// Target: packages/recipe-schema/test/quantity-laws.test.ts
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Quantity,
  type Term,
  ONE,
  UNITS,
  add,
  formatQuantity,
  isCanonicalQuantity,
  mul,
  neg,
  parseQuantity,
  rat,
  scaleQuantity,
  unitDef,
} from "../src/index.ts";

/** A fixed seed: the same cases run on every machine and every run. */
const RUNS = { seed: 133, numRuns: 500 } as const;

const UCUM = [...UNITS.keys()].sort();
const isTemperature = (unit: string | undefined) => unit !== undefined && unitDef(unit)?.dimension === "temperature";
const TEMPERATURES = UCUM.filter(isTemperature);
const NOT_TEMPERATURES = UCUM.filter((u) => !isTemperature(u));
const BOUNDS: readonly (">=" | "<=")[] = [">=", "<="];

/** Named units are Product-scoped UCUM annotations: "{clove}", "{pie}". */
const named = fc.stringMatching(/^\{[a-z][a-z0-9-]{0,7}\}$/);
const amount = fc
  .tuple(fc.bigInt({ min: 0n, max: 10n ** 6n }), fc.bigInt({ min: 1n, max: 1000n }))
  .map(([n, d]) => rat(n, d));
const positive = amount.filter((r) => r.n > 0n);

/** One canonical term in the unit given (none = a bare count); only a temperature may go below zero. */
const termIn = (unit: string | undefined, exact = false): fc.Arbitrary<Term> =>
  fc
    .record({
      approx: exact ? fc.constant(false) : fc.boolean(),
      lo: isTemperature(unit) ? fc.tuple(amount, fc.boolean()).map(([r, below]) => (below ? neg(r) : r)) : amount,
      span: fc.option(positive, { nil: undefined }),
      bound: fc.option(fc.constantFrom(...BOUNDS), { nil: undefined }),
    })
    .map(({ approx, lo, span, bound }) => ({
      approx,
      // A bound and a range never go together.
      ...(span === undefined && bound !== undefined ? { bound } : {}),
      lo,
      ...(span !== undefined ? { hi: add(lo, span) } : {}),
      ...(unit !== undefined ? { unit } : {}),
    }));

const anyUnit = fc.oneof(fc.constant(undefined), fc.constantFrom(...UCUM), named);
const term = (exact = false) => anyUnit.chain((u) => termIn(u, exact));
/** Amounts, ranges, bounds, "~", compound " + ", UCUM and named units, negative temperatures. */
const quantity = (exact = false): fc.Arbitrary<Quantity> =>
  fc.array(term(exact), { minLength: 1, maxLength: 4 }).map((terms) => ({ terms }));
const factor = positive;

describe("quantity grammar", () => {
  it("parses what it writes back to the same quantity, and what it writes is canonical", () => {
    fc.assert(
      fc.property(quantity(), (q) => {
        const s = formatQuantity(q);
        expect(parseQuantity(s)).toEqual(q);
        expect(isCanonicalQuantity(s)).toBe(true);
      }),
      RUNS,
    );
  });

  it("round-trips negative temperatures, including ranges below zero", () => {
    const below = fc
      .constantFrom(...TEMPERATURES)
      .chain((u) => termIn(u))
      .filter((t) => t.lo.n < 0n);
    fc.assert(
      fc.property(below, (t) => {
        const s = formatQuantity({ terms: [t] });
        expect(s.startsWith("-") || s.startsWith("~-") || /^~?[<>]=-/.test(s)).toBe(true);
        expect(parseQuantity(s)).toEqual({ terms: [t] });
      }),
      RUNS,
    );
  });

  it("refuses a negative amount in any unit but a temperature", () => {
    const unit = fc.oneof(fc.constant(undefined), fc.constantFrom(...NOT_TEMPERATURES), named);
    fc.assert(
      fc.property(unit, positive, (u, r) => {
        const s = formatQuantity({ terms: [{ approx: false, lo: neg(r), ...(u !== undefined ? { unit: u } : {}) }] });
        expect(() => parseQuantity(s)).toThrow(/only a temperature may be negative/);
        expect(isCanonicalQuantity(s)).toBe(false);
      }),
      RUNS,
    );
  });
});

describe("linear scaling", () => {
  it("composes: scaling by a, then b, is scaling by a × b", () => {
    fc.assert(
      fc.property(quantity(true), factor, factor, (q, a, b) => {
        expect(scaleQuantity(scaleQuantity(q, a), b)).toEqual(scaleQuantity(q, mul(a, b)));
      }),
      RUNS,
    );
  });

  it("multiplies every number, the top of a range too, and keeps units, bounds, and '~'", () => {
    fc.assert(
      fc.property(quantity(), factor, (q, a) => {
        const scaled = scaleQuantity(q, a);
        expect(scaled.terms).toHaveLength(q.terms.length);
        q.terms.forEach((t, i) => {
          const s = scaled.terms[i]!;
          expect(s.lo).toEqual(mul(t.lo, a));
          expect(s.hi).toEqual(t.hi && mul(t.hi, a));
          expect([s.approx, s.bound, s.unit]).toEqual([t.approx, t.bound, t.unit]);
        });
      }),
      RUNS,
    );
  });

  it("scaling by 1 changes nothing", () => {
    fc.assert(
      fc.property(quantity(true), (q) => {
        expect(scaleQuantity(q, ONE)).toEqual(q);
      }),
      RUNS,
    );
  });

  it("keeps a canonical quantity canonical under a positive factor", () => {
    fc.assert(
      fc.property(quantity(true), factor, (q, a) => {
        expect(isCanonicalQuantity(formatQuantity(scaleQuantity(q, a)))).toBe(true);
      }),
      RUNS,
    );
  });
});

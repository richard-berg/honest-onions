import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AMOUNT_PATTERN,
  BATCH_QUANTITY_PATTERN,
  EQUIPMENT_COUNT_PATTERN,
  QUANTITY_PATTERN,
  TERM_PATTERN,
  type Term,
  UNITS,
  UNIT_PATTERN,
  add,
  formatQuantity,
  formatRational,
  isCanonicalQuantity,
  isCanonicalRate,
  neg,
  parsePer,
  parseQuantity,
  rat,
  unitDef,
} from "../src/index.ts";

// The JSON Schema's patterns are a second statement of the quantity grammar. They may accept more than
// `isCanonicalQuantity()` (unreduced fractions, backward ranges), but never less: a valid document must validate.

/** A fixed seed: the same cases run on every machine and every run. */
const RUNS = { seed: 17, numRuns: 2000 } as const;

const UCUM = [...UNITS.keys()].sort();
const isTemperature = (unit: string | undefined) => unit !== undefined && unitDef(unit)?.dimension === "temperature";
const named = fc.stringMatching(/^\{[a-z][a-z0-9-]{0,7}\}$/);
const amount = fc
  .tuple(fc.bigInt({ min: 0n, max: 10n ** 6n }), fc.bigInt({ min: 1n, max: 1000n }))
  .map(([n, d]) => rat(n, d));
const positive = amount.filter((r) => r.n > 0n);

/** One canonical term in the unit given (none = a bare count); only a temperature may go below zero. */
const termIn = (unit: string | undefined): fc.Arbitrary<Term> =>
  fc
    .record({
      approx: fc.boolean(),
      lo: isTemperature(unit) ? fc.tuple(amount, fc.boolean()).map(([r, below]) => (below ? neg(r) : r)) : amount,
      span: fc.option(positive, { nil: undefined }),
      bound: fc.option(fc.constantFrom(">=" as const, "<=" as const), { nil: undefined }),
    })
    .map(({ approx, lo, span, bound }) => ({
      approx,
      ...(span === undefined && bound !== undefined ? { bound } : {}),
      lo,
      ...(span !== undefined ? { hi: add(lo, span) } : {}),
      ...(unit !== undefined ? { unit } : {}),
    }));
const unit = fc.oneof(fc.constant(undefined), fc.constantFrom(...UCUM), named);
/** Canonical quantity strings: amounts, ranges, bounds, "~", compound " + ", UCUM and named units. */
const quantity = fc
  .array(
    unit.chain((u) => termIn(u)),
    { minLength: 1, maxLength: 4 },
  )
  .map((terms) => formatQuantity({ terms }));
const matches = (pattern: string, s: string) => new RegExp(pattern, "u").test(s);

describe("the JSON Schema's quantity patterns, on generated canonical strings", () => {
  it("accept every canonical quantity, as a quantity and as an amount", () => {
    fc.assert(
      fc.property(quantity, (s) => {
        expect(isCanonicalQuantity(s), s).toBe(true);
        const [first, other] = parseQuantity(s).terms;
        expect(matches(TERM_PATTERN, s), s).toBe(!other);
        const dimension = first?.unit && unitDef(first.unit)?.dimension;
        expect(matches(BATCH_QUANTITY_PATTERN, s), s).toBe(
          !other && (!dimension || ["count", "mass", "volume", "length"].includes(dimension)),
        );
        expect(matches(QUANTITY_PATTERN, s), s).toBe(true);
        expect(matches(AMOUNT_PATTERN, s), s).toBe(true);
      }),
      RUNS,
    );
  });

  it("accept every canonical rate as an amount", () => {
    fc.assert(
      fc.property(quantity, named, (q, per) => {
        const s = `${q} per ${per}`;
        expect(isCanonicalRate(s), s).toBe(true);
        expect(matches(AMOUNT_PATTERN, s), s).toBe(true);
      }),
      RUNS,
    );
  });

  it("accept every canonical equipment count, per unit or as a quantity", () => {
    fc.assert(
      fc.property(amount, named, quantity, (count, per, q) => {
        const s = `${formatRational(count)} per ${per}`;
        expect(parsePer(s), s).toBeDefined();
        expect(matches(EQUIPMENT_COUNT_PATTERN, s), s).toBe(true);
        expect(matches(EQUIPMENT_COUNT_PATTERN, q), q).toBe(true);
      }),
      RUNS,
    );
  });

  it("accept every named unit", () => {
    fc.assert(
      fc.property(named, (u) => {
        expect(matches(UNIT_PATTERN, u), u).toBe(true);
      }),
      RUNS,
    );
  });
});

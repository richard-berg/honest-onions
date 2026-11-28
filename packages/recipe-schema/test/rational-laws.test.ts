// Target: packages/recipe-schema/test/rational-laws.test.ts
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Rational,
  ZERO,
  add,
  cmp,
  div,
  eq,
  formatRational,
  mul,
  neg,
  parseRational,
  rat,
  sub,
} from "../src/index.ts";

/** A fixed seed: the same cases run on every machine and every run. */
const RUNS = { seed: 133, numRuns: 500 } as const;

const BIG = 10n ** 12n;
const integer = fc.bigInt({ min: -BIG, max: BIG });
const nonZero = integer.filter((n) => n !== 0n);
const rational = fc.tuple(integer, fc.bigInt({ min: 1n, max: 10n ** 6n })).map(([n, d]) => rat(n, d));
const nonZeroRational = rational.filter((r) => r.n !== 0n);

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/** The sign of a − b, read off the exact numerator (independent of `cmp`). */
const sign = (a: Rational, b: Rational) => {
  const x = a.n * b.d - b.n * a.d;
  return x < 0n ? -1 : x > 0n ? 1 : 0;
};

describe("rational normal form", () => {
  it("keeps the denominator positive and the fraction reduced, without changing the value", () => {
    fc.assert(
      fc.property(integer, nonZero, (n, d) => {
        const r = rat(n, d);
        expect(r.d > 0n).toBe(true);
        expect(gcd(r.n, r.d)).toBe(1n);
        expect(r.n * d).toBe(n * r.d);
      }),
      RUNS,
    );
  });

  it("gives equal values the same representation", () => {
    fc.assert(
      fc.property(integer, nonZero, nonZero, (n, d, k) => {
        expect(rat(n * k, d * k)).toEqual(rat(n, d));
      }),
      RUNS,
    );
  });

  it("refuses a zero denominator", () => {
    fc.assert(
      fc.property(rational, (a) => {
        expect(() => div(a, ZERO)).toThrow(RangeError);
      }),
      RUNS,
    );
  });

  it("round-trips non-negative values through canonical text", () => {
    fc.assert(
      fc.property(rational, (a) => {
        const r = a.n < 0n ? neg(a) : a;
        expect(parseRational(formatRational(r))).toEqual(r);
      }),
      RUNS,
    );
  });
});

describe("rational arithmetic laws", () => {
  it("add and mul are commutative", () => {
    fc.assert(
      fc.property(rational, rational, (a, b) => {
        expect(add(a, b)).toEqual(add(b, a));
        expect(mul(a, b)).toEqual(mul(b, a));
      }),
      RUNS,
    );
  });

  it("add and mul are associative", () => {
    fc.assert(
      fc.property(rational, rational, rational, (a, b, c) => {
        expect(add(add(a, b), c)).toEqual(add(a, add(b, c)));
        expect(mul(mul(a, b), c)).toEqual(mul(a, mul(b, c)));
      }),
      RUNS,
    );
  });

  it("mul distributes over add", () => {
    fc.assert(
      fc.property(rational, rational, rational, (a, b, c) => {
        expect(mul(a, add(b, c))).toEqual(add(mul(a, b), mul(a, c)));
      }),
      RUNS,
    );
  });

  it("sub undoes add, and div undoes mul by anything but zero", () => {
    fc.assert(
      fc.property(rational, rational, nonZeroRational, (a, b, c) => {
        expect(add(sub(a, b), b)).toEqual(a);
        expect(div(mul(a, c), c)).toEqual(a);
        expect(mul(div(a, c), c)).toEqual(a);
      }),
      RUNS,
    );
  });
});

describe("cmp is a total order", () => {
  it("agrees with the sign of the difference, and with eq", () => {
    fc.assert(
      fc.property(rational, rational, (a, b) => {
        expect(cmp(a, b)).toBe(sign(a, b));
        expect(cmp(a, b)).toBe(sign(sub(a, b), ZERO));
        expect(eq(a, b)).toBe(cmp(a, b) === 0);
      }),
      RUNS,
    );
  });

  it("is reflexive: a value equals itself however it's written", () => {
    fc.assert(
      fc.property(integer, nonZero, nonZero, (n, d, k) => {
        expect(cmp(rat(n, d), rat(n, d))).toBe(0);
        expect(cmp(rat(n * k, d * k), rat(n, d))).toBe(0);
        expect(eq(rat(n * k, d * k), rat(n, d))).toBe(true);
      }),
      RUNS,
    );
  });

  it("is antisymmetric, and equal only for the same representation", () => {
    fc.assert(
      fc.property(rational, rational, (a, b) => {
        expect(cmp(b, a)).toBe(-cmp(a, b));
        if (cmp(a, b) === 0) expect(a).toEqual(b);
      }),
      RUNS,
    );
  });

  it("is transitive", () => {
    fc.assert(
      fc.property(rational, rational, rational, (a, b, c) => {
        // Some ordering of any three values meets the premise, so every run checks the law at least once.
        const orders: [Rational, Rational, Rational][] = [
          [a, b, c],
          [a, c, b],
          [b, a, c],
          [b, c, a],
          [c, a, b],
          [c, b, a],
        ];
        for (const [x, y, z] of orders) if (cmp(x, y) <= 0 && cmp(y, z) <= 0) expect(cmp(x, z)).toBeLessThanOrEqual(0);
      }),
      RUNS,
    );
  });
});

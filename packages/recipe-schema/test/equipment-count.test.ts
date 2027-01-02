// Target: packages/recipe-schema/test/equipment-count.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  localReferenceId,
  Bundle,
  EQUIPMENT_COUNT_PATTERN,
  contentId,
  parsePer,
  parseStrictJson,
} from "../src/index.ts";

// #137: a "per" equipment count with a non-canonical number is an error that safeParse returns, never a throw.

const NON_CANONICAL = [
  "2/4 per {serving}",
  "4/1 per {serving}",
  "1/1 per {serving}",
  "0/3 per {serving}",
  "01 per {serving}",
];
const MESSAGE = "equipment count must be a quantity or 'n per {unit}'";

const bundle = (count: string) => ({
  format: "recipe-graph/2.0",
  implementations: [
    {
      id: "t",
      produces: [{ port: "out", product: localReferenceId("p", "water") }],
      params: {},
      equipment: { glass: { count } },
      nodes: [{ id: "pour", kind: "op", technique: localReferenceId("t", "x"), text: "pour" }],
      outputs: { out: { from: "pour" } },
    },
  ],
});

describe("parsePer", () => {
  it.each(NON_CANONICAL)("returns undefined for %s", (s) => {
    expect(parsePer(s)).toBeUndefined();
  });

  it("still reads canonical per counts", () => {
    expect(parsePer("1/2 per {serving}")).toEqual({ count: { n: 1n, d: 2n }, per: "{serving}" });
    expect(parsePer("0 per {guest}")).toEqual({ count: { n: 0n, d: 1n }, per: "{guest}" });
    expect(parsePer("12 per {serving}")).toEqual({ count: { n: 12n, d: 1n }, per: "{serving}" });
  });
});

describe("Bundle.safeParse on an equipment count", () => {
  it.each(NON_CANONICAL)("returns the count error for %s instead of throwing", (count) => {
    const r = Bundle.safeParse(bundle(count));
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toEqual([MESSAGE]);
  });

  it("accepts canonical counts, per unit or as a quantity", () => {
    for (const count of ["1/2 per {serving}", "1 per {serving}", "2", "1-2"])
      expect(Bundle.safeParse(bundle(count)).success, count).toBe(true);
  });
});

describe("the JSON Schema pattern on the same strings (premise)", () => {
  it("matches only the unreduced fraction, the documented gap", () => {
    const re = new RegExp(EQUIPMENT_COUNT_PATTERN, "u");
    expect(NON_CANONICAL.filter((s) => re.test(s))).toEqual(["2/4 per {serving}"]);
  });
});

describe("fixtures", () => {
  const dir = join(import.meta.dirname, "../../../fixtures/recipes");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  it("all still parse, and parsing leaves their content ids alone", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const raw = parseStrictJson(readFileSync(join(dir, f), "utf8"));
      expect(Bundle.safeParse(raw).success, f).toBe(true);
      expect(contentId(Bundle.parse(raw)), f).toBe(contentId(raw));
    }
  });
});

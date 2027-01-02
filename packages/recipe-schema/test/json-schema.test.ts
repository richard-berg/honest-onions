// Target: packages/recipe-schema/test/json-schema.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  AMOUNT_PATTERN,
  Bundle,
  EQUIPMENT_COUNT_PATTERN,
  FORMAT,
  JSON_SCHEMA_ID,
  QUANTITY_PATTERN,
  UNEXPRESSED_RULES,
  UNITS,
  UNIT_PATTERN,
  bundleJsonSchema,
  isCanonicalQuantity,
  parseStrictJson,
} from "../src/index.ts";

const file = join(import.meta.dirname, "../schema/recipe-graph-2.schema.json");
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const raw = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ f, json: parseStrictJson(readFileSync(join(fixtures, f), "utf8")) }));

/** An independent validator for the checked-in file (Ajv, draft 2020-12). */
const validate = new Ajv2020({ allErrors: true }).compile(JSON.parse(readFileSync(file, "utf8")));
const matches = (pattern: string, s: string) => new RegExp(pattern, "u").test(s);

describe("the checked-in JSON Schema", () => {
  it("is what `pnpm schema` generates from the Zod schema (run `pnpm schema` if this fails)", () => {
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(bundleJsonSchema());
  });

  it("is draft 2020-12 with an honestonions.org $id, and lists what it can't check", () => {
    const schema = bundleJsonSchema();
    expect(schema["$schema"]).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema["$id"]).toBe(JSON_SCHEMA_ID);
    expect(JSON_SCHEMA_ID).toBe("https://honestonions.org/schema/recipe-graph-2.schema.json");
    for (const rule of UNEXPRESSED_RULES) expect(schema["$comment"]).toContain(rule);
    expect(UNEXPRESSED_RULES).toHaveLength(5);
  });

  it.each([FORMAT, "recipe-graph/1.0", "recipe-graph/2.1", "recipe-graph/2x0"])(
    "accepts only the writer's exact format in both readers (%s)",
    (format) => {
      const bundle = { format, implementations: [] };
      expect(validate(bundle)).toBe(format === FORMAT);
      expect(Bundle.safeParse(bundle).success).toBe(format === FORMAT);
    },
  );

  it("checks the kind and alphabet of a reference and leaves the checksum to the Reader", () => {
    const bundle = (id: string) => ({
      format: "recipe-graph/2.0",
      products: [{ id, slug: "stock", name: "Stock" }],
      implementations: [],
    });
    for (const invalid of ["stock", "t-42nz8uvsa7p", "p-7q3k5rh2nu0"]) expect(validate(bundle(invalid))).toBe(false);
    const mistyped = bundle("p-7q3k5rh2nu8");
    expect(validate(mistyped)).toBe(true);
    expect(Bundle.safeParse(mistyped).success).toBe(false);
  });

  it("gives every fixture the same verdict as Zod", () => {
    for (const { f, json } of raw) {
      expect(validate(json), `${f}: ${JSON.stringify(validate.errors?.slice(0, 3))}`).toBe(
        Bundle.safeParse(json).success,
      );
    }
    expect(raw.length).toBeGreaterThan(10);
  });

  it.each(["food", "appliance"])("allows a place and rejects a performer role for %s, as Zod does", (actor) => {
    const bundle = Bundle.parse(raw.find((r) => r.f === "whipped-cream.json")!.json);
    const op = bundle.implementations[0]!.nodes.find((n) => n.kind === "op")!;
    Object.assign(op, { actor, place: "table" });
    expect(Bundle.safeParse(bundle).success).toBe(true);
    expect(validate(bundle)).toBe(true);
    Object.assign(op, { role: "server" });
    expect(Bundle.safeParse(bundle).success).toBe(false);
    expect(validate(bundle)).toBe(false);
  });

  it.each([
    [{ qty: "~1-2 {liner}" }, true],
    [{ qty: ">=1 {liner}" }, true],
    [{ qty: "1 cm" }, true],
    [{ qty: "2 g" }, true],
    [{ qty: "~1/2 [cup_us]" }, true],
    [{ qty: "1 Cel" }, false],
    [{ qty: "-1 Cel" }, false],
    [{ qty: "2 %" }, false],
    [{ qty: "1 min" }, false],
    [{ qty: "1 {liner} + 1/2 {liner}" }, false],
    [{ ratio_group: "pair" }, false],
  ] as const)("checks per-batch inputs with %j consistently", (fields, accepted) => {
    const bundle = Bundle.parse(raw.find((r) => r.f === "whipped-cream.json")!.json);
    const input = bundle.implementations[0]!.nodes.find((n) => n.kind === "input")!;
    Object.assign(input, { scaling: "fixed", qty: "1 {liner}" }, fields);
    expect(validate(bundle)).toBe(true);
    expect(Bundle.safeParse(bundle).success).toBe(true);
    input.per_batch = "box";
    expect(validate(bundle)).toBe(accepted);
    expect(Bundle.safeParse(bundle).success).toBe(accepted);
  });

  it("rejects a malformed quantity in a fixture, as Zod does, and accepts an unreduced one that only Zod rejects", () => {
    const whipped = raw.find((r) => r.f === "whipped-cream.json")!.json;
    const withQty = (qty: string) => {
      const copy = structuredClone(whipped) as { implementations: { nodes: { kind: string; qty?: string }[] }[] };
      const input = copy.implementations[0]!.nodes.find((n) => n.kind === "input" && typeof n.qty === "string")!;
      input.qty = qty;
      return copy;
    };
    for (const bad of ["0.5 [cup_us]", "1 [cup]", "-1 [cup_us]"]) {
      expect(Bundle.safeParse(withQty(bad)).success, bad).toBe(false);
      expect(validate(withQty(bad)), bad).toBe(false);
    }
    // A documented gap: the pattern checks the shape, not that the fraction is reduced.
    expect(Bundle.safeParse(withQty("2/4 [cup_us]")).success).toBe(false);
    expect(validate(withQty("2/4 [cup_us]"))).toBe(true);
  });
});

describe("quantity patterns", () => {
  const canonical = [
    "1/2 [cup_us]",
    "9/4 [lb_av]",
    "1 [cup_us] + 2 [tbs_us]",
    "30-45 s",
    ">=4 h",
    "~1 {pinch}",
    "5",
    "0",
    "175-180 [degF]",
    "60 %",
    "-5 Cel",
    "-18--15 Cel",
    "-5-0 Cel",
    ">=-196 Cel",
    "~-3/2 Cel",
  ];

  it("accept every canonical quantity", () => {
    for (const s of canonical) {
      expect(isCanonicalQuantity(s), s).toBe(true);
      expect(matches(QUANTITY_PATTERN, s), s).toBe(true);
      expect(matches(AMOUNT_PATTERN, s), s).toBe(true);
    }
  });

  it("reject what's wrong in shape: decimals, unknown units, mixed numbers, '/1', '0/2', '-0', a bound on a range, a negative amount", () => {
    const bad = [
      "0.5 [cup_us]",
      "1  cup",
      "1 [cup]",
      "1 1/2 [cup_us]",
      "4/1 g",
      "0/2 g",
      "-0 Cel",
      ">=1-2 h",
      "-5 g",
      "-1 {clove}",
      "5 + ",
      "1 [cup_us] per guest",
    ];
    for (const s of bad) {
      expect(isCanonicalQuantity(s), s).toBe(false);
      expect(matches(QUANTITY_PATTERN, s), s).toBe(false);
    }
  });

  it("accept what only Zod can reject: unreduced fractions and backward ranges (the documented gap)", () => {
    for (const s of ["2/4 [cup_us]", "3-2 min"]) {
      expect(isCanonicalQuantity(s), s).toBe(false);
      expect(matches(QUANTITY_PATTERN, s), s).toBe(true);
    }
  });

  it("accept rates as amounts, equipment counts per unit, and every unit in the table", () => {
    expect(matches(AMOUNT_PATTERN, "1 [cup_us] per {guest}")).toBe(true);
    expect(matches(QUANTITY_PATTERN, "1 [cup_us] per {guest}")).toBe(false);
    expect(matches(EQUIPMENT_COUNT_PATTERN, "1 per {serving}")).toBe(true);
    expect(matches(EQUIPMENT_COUNT_PATTERN, "2")).toBe(true);
    expect(matches(EQUIPMENT_COUNT_PATTERN, "1 per serving")).toBe(false);
    for (const code of UNITS.keys()) expect(matches(UNIT_PATTERN, code), code).toBe(true);
    expect(matches(UNIT_PATTERN, "{stick}")).toBe(true);
    expect(matches(UNIT_PATTERN, "[cup]")).toBe(false);
  });
});

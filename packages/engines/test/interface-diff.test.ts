// Target: packages/engines/test/interface-diff.test.ts
// Interface diff: can every parent that used `a` use `b`? (domain model › Versioning › Interface diff, #331).
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Bundle, canonicalJson, parseStrictJson } from "@honestonions/recipe-schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Resolved, buildLibrary, interfaceDiff } from "../src/core/index.ts";

/** A small sauce recipe and the Products it names; each test edits one part. */
interface Parts {
  produces: Record<string, unknown>[];
  params: Record<string, unknown>;
  applies: Record<string, unknown>;
  nodes: Record<string, unknown>[];
  storage: Record<string, unknown>[];
  conversions: Record<string, unknown>[];
  maturity: string;
  peakValues: string[];
  raw: string[];
}
const BASE: Parts = {
  produces: [{ port: "out", product: productId("sauce"), state: { heat: ["mild", "hot"] } }],
  params: {
    servings: { kind: "scale", default: "4 {serving}" },
    peak: { kind: "state", of: `${productId("sauce")}.peak`, default: "soft" },
  },
  applies: { servings: { min: "2 {serving}", max: "8 {serving}" } },
  nodes: [
    { id: "cream", kind: "input", product: productId("cream"), qty: "1 [cup_us]" },
    { id: "stock", kind: "input", product: productId("stock"), open: true },
    { id: "simmer", kind: "op", technique: techniqueId("simmer"), in: ["cream", "stock"], text: "Simmer." },
  ],
  storage: [{ condition: "fridge", max: "3 d" }],
  conversions: [{ qty: "1 [cup_us]", equals: "240 g" }],
  maturity: "L2",
  peakValues: ["soft", "stiff"],
  raw: [],
};

function resolved(edit: Partial<Parts> = {}): Resolved {
  const p = { ...BASE, ...edit };
  const product = (id: string, more: Record<string, unknown> = {}) => ({
    id: productId(id),
    slug: id,
    name: id,
    ...more,
  });
  const lib = buildLibrary([
    Bundle.parse({
      format: "recipe-graph/2.0",
      products: [
        product("sauce", {
          state: { peak: { values: p.peakValues }, heat: { values: ["mild", "hot", "fiery"] } },
          conversions: [{ qty: "1 {serving}", equals: "100 g" }],
        }),
        product("hot-sauce", { is_a: [productId("sauce")] }),
        product("gravy"),
        product("cream", { allergens: ["dairy"] }),
        product("stock"),
        product("brown-stock", { is_a: [productId("stock")] }),
        product("pecan", { allergens: ["tree-nut"] }),
        product("oil"),
      ],
      implementations: [
        {
          id: "sauce",
          maturity: p.maturity,
          ...(p.raw.length ? { raw_ingredients: p.raw } : {}),
          produces: p.produces,
          params: p.params,
          applies: p.applies,
          nodes: p.nodes,
          outputs: Object.fromEntries(
            p.produces.map((o) => [
              String(o["port"]),
              { from: "simmer", storage: p.storage, conversions: p.conversions },
            ]),
          ),
        },
      ],
    }),
  ]);
  return { lib, id: "sauce" };
}

/** The base with these nodes replacing (by id) or following the base's. */
const nodes = (...changes: Record<string, unknown>[]): Record<string, unknown>[] => {
  const ids = new Set(changes.map((n) => n["id"]));
  return [...BASE.nodes.filter((n) => !ids.has(n["id"])), ...changes];
};
const output = (patch: Record<string, unknown>) => [{ ...BASE.produces[0], ...patch }];
const params = (patch: Record<string, unknown>) => ({ ...BASE.params, ...patch });
const servings = (patch: Record<string, unknown>) =>
  params({ servings: { kind: "scale", default: "4 {serving}", ...patch } });

const base = resolved();
const breaks = (edit: Partial<Parts>, part: string, from: Resolved = base) => {
  const d = interfaceDiff(from, resolved(edit));
  expect(d.compatibility).toBe("breaking");
  expect(d.reasons.map((r) => r.part)).toContain(part);
  for (const r of d.reasons) expect(r.reason).not.toBe("");
};
const keeps = (edit: Partial<Parts>, from: Resolved = base) => {
  expect(interfaceDiff(from, resolved(edit))).toEqual({ compatibility: "compatible", reasons: [] });
};

describe("interfaceDiff", () => {
  it("is compatible with no reasons between a recipe and itself", () => {
    keeps({});
  });

  it("leaves steps, text, and ingredients a parent can't name compatible", () => {
    keeps({
      nodes: nodes({ id: "simmer", kind: "op", technique: techniqueId("boil"), in: ["cream", "stock"], text: "Boil." }),
    });
    keeps({ nodes: nodes({ id: "cream", kind: "input", product: productId("cream"), qty: "2 [cup_us]" }) });
  });

  it("Products and ports", () => {
    breaks({ produces: output({ port: "other" }) }, "products");
    breaks({ produces: output({ product: productId("gravy") }) }, "products");
    breaks({ produces: [...BASE.produces, { port: "second", product: productId("sauce") }] }, "products");
    keeps({ produces: output({ product: productId("hot-sauce") }) });
    keeps({ produces: [...BASE.produces, { port: "second", product: productId("gravy") }] });
  });

  it("Output states", () => {
    breaks({ produces: output({ state: { heat: ["mild"] } }) }, "output-state");
    breaks({ produces: output({ state: undefined }) }, "output-state");
    keeps({ produces: output({ state: { heat: ["mild", "hot", "fiery"] } }) });
  });

  it("Scale params", () => {
    breaks({ params: { peak: BASE.params["peak"] }, applies: {} }, "scale-param");
    breaks({ params: servings({ default: "6 {serving}" }) }, "scale-param");
    breaks({ params: servings({ default: "4 [cup_us]" }), applies: {} }, "scale-param");
    breaks({ params: servings({ measures: "input" }) }, "scale-param");
    breaks({ params: servings({ step: "4 {serving}" }) }, "scale-param");
    breaks(
      { produces: output({ qty: "2 [cup_us]" }) },
      "scale-param",
      resolved({ produces: output({ qty: "1 [cup_us]" }) }),
    );
  });

  it("State params", () => {
    breaks({ params: { servings: BASE.params["servings"] } }, "state-param");
    breaks(
      { params: params({ peak: { kind: "state", of: `${productId("sauce")}.peak`, default: "stiff" } }) },
      "state-param",
    );
    breaks({ peakValues: ["soft"] }, "state-param");
    keeps({ peakValues: ["soft", "stiff", "firm"] });
    keeps({ params: params({ heat: { kind: "state", of: `${productId("sauce")}.heat`, default: "mild" } }) });
  });

  it("applies", () => {
    breaks({ applies: { servings: { min: "3 {serving}", max: "8 {serving}" } } }, "applies");
    breaks({ applies: { servings: { min: "2 {serving}", max: "6 {serving}" } } }, "applies");
    breaks({}, "applies", resolved({ applies: {} }));
    keeps({ applies: { servings: { min: "1 {serving}", max: "12 {serving}" } } });
    keeps({ applies: {} });
  });

  const fat = (dflt: string, options: string[]) => ({
    id: "fat",
    kind: "choice",
    default: dflt,
    options: Object.fromEntries(options.map((o) => [o, { product: productId(o), qty: "1 [tbs_us]" }])),
  });
  const withFat = (node: Record<string, unknown>) => ({
    nodes: nodes(node, {
      id: "simmer",
      kind: "op",
      technique: techniqueId("simmer"),
      in: ["cream", "stock", "fat"],
      text: "Simmer.",
    }),
  });

  it("Choices", () => {
    const two = resolved(withFat(fat("oil", ["oil", "cream"])));
    breaks(withFat(fat("oil", ["oil"])), "choice", two);
    breaks(withFat(fat("cream", ["oil", "cream"])), "choice", two);
    breaks(withFat({ id: "fat", kind: "input", product: productId("oil"), qty: "1 [tbs_us]" }), "choice", two);
    keeps(withFat(fat("oil", ["oil", "cream", "stock"])), two);
    const one = resolved(withFat({ id: "fat", kind: "input", product: productId("oil"), qty: "1 [tbs_us]" }));
    keeps(withFat(fat("oil", ["oil", "cream"])), one);
    breaks(withFat(fat("cream", ["oil", "cream"])), "choice", one);
  });

  it("refuses a comparison if an alternative pin fails to expand on either side", () => {
    const optional = resolved(
      withFat({
        id: "fat",
        kind: "choice",
        default: "plain",
        options: {
          plain: { product: productId("oil"), qty: "1 g" },
          missing: { product: productId("oil"), qty: "1 g", measured: "after", select: { implementation: "missing" } },
        },
      }),
    );
    const options = { requireResolved: true } as const;
    expect(interfaceDiff(base, optional, options)).toBeUndefined();
    expect(interfaceDiff(optional, base, options)).toBeUndefined();
    expect(interfaceDiff(base, base, options)).toEqual({ compatibility: "compatible", reasons: [] });
  });

  it("Open inputs", () => {
    const stock = (patch: Record<string, unknown>) =>
      nodes({ id: "stock", kind: "input", product: productId("stock"), open: true, ...patch });
    breaks(
      {
        nodes: nodes(
          { id: "broth", kind: "input", product: productId("stock"), open: true },
          { id: "simmer", kind: "op", technique: techniqueId("simmer"), in: ["cream", "broth"], text: "Simmer." },
        ).filter((n) => n["id"] !== "stock"),
      },
      "open-input",
    );
    breaks({ nodes: stock({ product: productId("gravy") }) }, "open-input");
    breaks({ nodes: stock({ product: productId("brown-stock") }) }, "open-input");
    keeps({ nodes: stock({}) }, resolved({ nodes: stock({ product: productId("brown-stock") }) }));
    breaks({ nodes: nodes({ id: "herbs", kind: "input", product: productId("oil"), open: true }) }, "open-input");
  });

  it("Storage of an output", () => {
    breaks({ storage: [{ condition: "freezer", max: "3 d" }] }, "storage");
    breaks({ storage: [{ condition: "fridge", max: "2 d" }] }, "storage");
    const assumed = resolved({ storage: [{ condition: "fridge" }] });
    keeps({}, assumed);
    keeps({ storage: [{ condition: "fridge", max: "4 d" }] }, assumed);
    const shorter = interfaceDiff(assumed, resolved({ storage: [{ condition: "fridge", max: "2 d" }] }));
    expect(shorter.compatibility).toBe("breaking");
    expect(shorter.reasons[0]?.reason).toContain("3 d (imputed)");
    keeps({ storage: [{ condition: "fridge", max: "4 d" }] });
    keeps({
      storage: [
        { condition: "fridge", max: "3 d" },
        { condition: "freezer", max: "30 d" },
      ],
    });
  });

  it.each([
    ["fridge, wrapped", "5 d", "3 d"],
    ["freezer", "4 mo", "3 mo"],
    ["counter", "3 h", "2 h"],
  ])("checks the imputed %s limit when a written max is dropped", (condition, longer, imputed) => {
    const to = { storage: [{ condition }] };
    const from = (max: string) => resolved({ storage: [{ condition, max }] });
    const diff = interfaceDiff(from(longer), resolved(to));
    expect(diff.compatibility).toBe("breaking");
    expect(diff.reasons).toEqual([
      {
        part: "storage",
        at: `out/${condition}`,
        reason: `storage ${condition} of out now lasts only ${imputed} (imputed)`,
      },
    ]);
    keeps(to, from(imputed));
    keeps(to, from("1 h"));
  });

  it.each([
    ["3-5 d", "breaking"],
    ["1 d + 1 h", "compatible"],
    ["2 d + 24 h", "compatible"],
    ["2 d + 25 h", "breaking"],
  ])("compares a removed fridge max of %s using the scheduled duration", (max, expected) => {
    const from = resolved({ storage: [{ condition: "fridge", max }] });
    const to = resolved({ storage: [{ condition: "fridge" }] });
    expect(interfaceDiff(from, to).compatibility).toBe(expected);
  });

  it("Conversions of an output", () => {
    breaks(
      { conversions: [{ qty: "1 [tbs_us]", equals: "15 g" }] },
      "conversions",
      resolved({ conversions: [{ qty: "1 {cube}", equals: "15 g" }] }),
    );
    keeps({ conversions: [{ qty: "1 [cup_us]", equals: "250 g" }] });
    keeps({ conversions: [...BASE.conversions, { qty: "1 {cube}", equals: "15 g" }] });
  });

  it("Allergens of the default resolution and of every choice ", () => {
    const nut = { id: "nut", kind: "input", product: productId("pecan"), qty: "10 g" };
    breaks({ nodes: nodes(nut) }, "allergens");

    const simmer = { id: "simmer", kind: "op", technique: techniqueId("simmer"), in: ["stock"], text: "Simmer." };
    keeps({ nodes: nodes(simmer).filter((n) => n["id"] !== "cream") });
  });

  it("Maturity: breaking only below L1", () => {
    breaks(
      {
        maturity: "L0",
        raw: ["cream"],
        params: {},
        applies: {},
        nodes: [{ id: "simmer", kind: "op", technique: techniqueId("simmer"), text: "Simmer." }],
      },
      "maturity",
    );
    keeps({ maturity: "L1" });
  });

  const dir = join(import.meta.dirname, "../../../fixtures/recipes");
  const fixtures = buildLibrary(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
  );

  it("is compatible with no reasons between each fixture and itself", () => {
    for (const id of fixtures.implementations.keys()) {
      const side = { lib: fixtures, id };
      expect(interfaceDiff(side, side)).toEqual({ compatibility: "compatible", reasons: [] });
    }
  });

  const RUNS = { seed: 43, numRuns: 100 } as const;

  const edits: Partial<Parts>[] = [
    {},
    { applies: {} },
    { applies: { servings: { min: "1 {serving}", max: "12 {serving}" } } },
    { produces: output({ product: productId("hot-sauce") }) },
    { produces: output({ state: { heat: ["mild", "hot", "fiery"] } }) },
    { produces: [...BASE.produces, { port: "second", product: productId("gravy") }] },
    { storage: [{ condition: "fridge", max: "4 d" }] },
    { peakValues: ["soft"] },
    { storage: [{ condition: "fridge", max: "2 d" }] },
    withFat(fat("oil", ["oil", "cream"])),
  ];
  const side = fc
    .subarray(edits, { maxLength: 3 })
    .map((es) => resolved(es.reduce<Partial<Parts>>((all, e) => ({ ...all, ...e }), {})));

  it("is deterministic and leaves both resolved libraries unchanged", () => {
    fc.assert(
      fc.property(side, side, (a, b) => {
        // The library indexes are Maps, so a JSON snapshot would lose their entries.
        const before = structuredClone([a, b]);
        const first = canonicalJson(interfaceDiff(a, b));
        expect(canonicalJson(interfaceDiff(a, b))).toBe(first);
        expect([a, b]).toStrictEqual(before);
      }),
      RUNS,
    );
  });

  it("carries compatibility from a to b and b to c over to a to c", () => {
    let chains = 0;
    const ok = (a: Resolved, b: Resolved) => interfaceDiff(a, b).compatibility === "compatible";
    fc.assert(
      fc.property(side, side, side, (a, b, c) => {
        if (!ok(a, b) || !ok(b, c)) return;
        chains++;
        expect(ok(a, c)).toBe(true);
      }),
      { ...RUNS, numRuns: 200 },
    );
    expect(chains).toBeGreaterThan(0);
  });
});

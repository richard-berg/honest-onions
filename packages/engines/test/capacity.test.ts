import { Bundle, FORMAT, convertQuantity, displayQuantity, parseQuantity, rat } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import {
  type CapacityRequirement,
  buildLibrary,
  expand,
  planCapacityBatches,
  singleStepDemand,
} from "../src/core/index.ts";
import { shoppingListForCooks } from "../src/scale/index.ts";
import { productId, techniqueId } from "./references.ts";

const stock = productId("stock");
const liner = productId("liner");
const bundle = Bundle.parse({
  format: FORMAT,
  products: [
    { id: stock, slug: "stock", name: "Stock", state: { texture: { values: ["thin", "thick"] } } },
    { id: liner, slug: "liner", name: "Liner" },
  ],
  implementations: [
    {
      id: "portion",
      produces: [{ port: "out", product: stock }],
      params: { volume: { kind: "scale", default: "1 L" } },
      nodes: [
        { id: "liquid", kind: "input", product: stock, qty: "1 L" },
        {
          id: "pack",
          kind: "op",
          technique: techniqueId("pack"),
          text: "Pack the stock in lined containers.",
          in: ["liquid"],
        },
        {
          id: "packing",
          kind: "choice",
          default: "omit",
          options: { include: { inline: ["pack"], result: "pack" }, omit: { inline: [], result: "liquid" } },
        },
      ],
      outputs: { out: { from: "packing" } },
    },
  ],
});
const lib = buildLibrary([bundle], new Map([[stock, [{ state: { texture: "thick" }, qty: "1 L", equals: "1200 g" }]]]));

function portion(volume: string, packed = true) {
  const exp = expand(lib, "portion", { params: { volume }, choose: { packing: packed ? "include" : "omit" } });
  expect(lib.issues).toEqual([]);
  expect(exp.issues).toEqual([]);
  return exp;
}

describe("a step's exact input amount", () => {
  it("uses the expanded draw, including a partial amount that would round for display", () => {
    const exp = portion("2 L");
    const step = exp.nodes.find((n) => n.path === "pack")!;
    expect(singleStepDemand(exp, lib, step)).toEqual(parseQuantity("2 L"));
    const qty = parseQuantity("27/32 L");
    step.inputs = [{ from: "liquid", qty }];
    expect(singleStepDemand(exp, lib, step)).toEqual(qty);
    step.inputs.push({ from: "liquid", qty });
    expect(singleStepDemand(exp, lib, step)).toBeUndefined();
  });

  it("requires a known positive draw within its supply", () => {
    const exp = portion("2 L");
    const step = exp.nodes.find((n) => n.path === "pack")!;
    for (const text of ["0 L", "3 L", "1-2 L", "~1 L", "50 %"]) {
      step.inputs = [{ from: "liquid", qty: parseQuantity(text) }];
      expect(singleStepDemand(exp, lib, step)).toBeUndefined();
    }
    step.inputs = [{ from: "liquid", asNeeded: true }];
    expect(singleStepDemand(exp, lib, step)).toBeUndefined();
    step.inputs = [{ from: "liquid", uncertainQty: true }];
    expect(singleStepDemand(exp, lib, step)).toBeUndefined();
  });
});

const requirement: CapacityRequirement = {
  product: stock,
  measured: "after",
  items: ["container-1"],
  usableCapacity: parseQuantity("1 L"),
  perBatch: [{ product: liner, qty: parseQuantity("1 {liner}") }],
};

function plan(req: CapacityRequirement) {
  return planCapacityBatches(portion("1 L"), lib, new Map([["pack", req]]));
}

describe("consumables for capacity-limited operations (#132)", () => {
  it.each([
    ["2 L", 2],
    ["21/10 L", 3],
    ["20000000000000001/10000000000000000 L", 3],
  ] as const)("uses one liner per full or partial batch for a Cook making %s", (volume, count) => {
    const exp = portion(volume);
    const demand = exp.nodes.find((n) => n.path === "liquid")!.qty!;
    const result = planCapacityBatches(exp, lib, new Map([["pack", { ...requirement, demand }]]));
    expect(result.issues).toEqual([]);
    expect(result.plans).toEqual([
      {
        path: "pack",
        demand,
        batches: rat(count),
        rounds: rat(count),
        consumables: [{ product: liner, qty: parseQuantity(`${count} {liner}`) }],
      },
    ]);
  });

  it("counts no consumables for an omitted op, even when its input survives", () => {
    const exp = portion("2 L", false);
    expect(exp.nodes.some((n) => n.path === "pack")).toBe(false);
    expect(
      planCapacityBatches(exp, lib, new Map([["pack", { ...requirement, demand: parseQuantity("2 L") }]])),
    ).toEqual({ plans: [], issues: [] });
  });

  it("keeps the count when different display units hide a partial final batch", () => {
    const ml = parseQuantity("2001 mL");
    const liters = convertQuantity(ml, parseQuantity("1 L"), [])!;
    expect(displayQuantity(ml)).toBe("2001 ml");
    expect(displayQuantity(liters)).toBe("about 2 l");
    const byUnit = (demand: typeof ml) => plan({ ...requirement, demand }).plans;
    expect(byUnit(ml)).toEqual(byUnit(liters));
    expect(byUnit(liters)[0]?.batches).toEqual(rat(3));
  });

  it("uses distinct physical items concurrently without pooling fill limits or changing per-batch needs", () => {
    const req = {
      ...requirement,
      demand: parseQuantity("2100 mL"),
      perBatch: [
        { product: liner, qty: parseQuantity("2 {liner}") },
        { product: productId("tape"), qty: parseQuantity("7/2 cm") },
      ],
    };
    const once = plan({ ...req, items: ["a", "a"] }).plans[0];
    expect(once).toMatchObject({
      batches: rat(3),
      rounds: rat(3),
      consumables: [
        { product: liner, qty: parseQuantity("6 {liner}") },
        { product: productId("tape"), qty: parseQuantity("21/2 cm") },
      ],
    });
    expect(plan({ ...req, items: ["a", "b"] }).plans).toEqual([{ ...once, rounds: rat(2) }]);
    expect(plan({ ...req, perBatch: [] }).plans[0]?.consumables).toEqual([]);
  });

  it("reports both missing usable fill and missing conversion even when nominal volume is known", () => {
    const req: CapacityRequirement = {
      product: stock,
      measured: "after",
      demand: parseQuantity("2855 g"),
      nominalCapacity: parseQuantity("1 L"),
      items: ["a"],
      perBatch: requirement.perBatch,
    };
    expect(plan(req)).toEqual({
      plans: [],
      issues: [
        "pack: need a known positive usable fill limit",
        `pack: demand 2855 g not comparable with 1 L for ${stock} in the measured state`,
      ],
    });
    expect(plan({ ...req, state: { texture: "thick" } })).toEqual({
      plans: [],
      issues: ["pack: need a known positive usable fill limit"],
    });
  });

  it("uses facts for the measured state, preferring explicit output conversions and bypassing both before a transform", () => {
    const req = { ...requirement, demand: parseQuantity("2400 g"), state: { texture: "thick" } };
    expect(plan(req).plans).toMatchObject([{ demand: parseQuantity("~2 L"), batches: rat(2) }]);
    const override = { ...req, outputConversions: [{ qty: "1 L", equals: "900 g" }] };
    expect(plan(override).plans).toMatchObject([{ demand: parseQuantity("~8/3 L"), batches: rat(3) }]);
    for (const unresolved of [
      { ...req, state: { texture: "thin" } },
      { ...override, measured: "before" as const },
    ]) {
      expect(plan(unresolved)).toEqual({
        plans: [],
        issues: [`pack: demand 2400 g not comparable with 1 L for ${stock} in the measured state`],
      });
    }
  });

  it("accepts a supported two-fact conversion and does not use a range as a density", () => {
    const req = {
      ...requirement,
      demand: parseQuantity("2250 g"),
      outputConversions: [
        { qty: "1 {portion}", equals: "750 g" },
        { qty: "1 {portion}", equals: "1/2 L" },
      ],
    };
    expect(plan(req).plans).toMatchObject([{ demand: parseQuantity("~3/2 L"), batches: rat(2) }]);
    expect(plan({ ...req, outputConversions: [{ qty: "1 L", equals: "700-900 g" }] })).toEqual({
      plans: [],
      issues: [`pack: demand 2250 g not comparable with 1 L for ${stock} in the measured state`],
    });
  });

  it("keeps a ranged fact ahead of a lower priority point fact, even along a two-fact conversion", () => {
    const req = { ...requirement, demand: parseQuantity("2400 g") };
    const direct = { qty: "1 L", equals: "700-900 g" };
    const indirect = { qty: "1 {portion}", equals: "700-900 g" };
    for (const input of [
      { ...req, state: { texture: "thick" }, outputConversions: [direct] },
      { ...req, state: { texture: "thick" }, outputConversions: [{ qty: "1 L", equals: "0-900 g" }] },
      {
        ...req,
        outputConversions: [indirect, { qty: "1 {portion}", equals: "1200 g" }, { qty: "1 {portion}", equals: "1 L" }],
      },
    ]) {
      expect(plan(input)).toEqual({
        plans: [],
        issues: [`pack: demand 2400 g not comparable with 1 L for ${stock} in the measured state`],
      });
    }
    // An unrelated range does not affect a suitable direct conversion.
    expect(plan({ ...req, state: { texture: "thick" }, outputConversions: [indirect] }).plans[0]?.batches).toEqual(
      rat(2),
    );
  });

  it.each(["0 L", "~1 L", "1-2 L", ">=1 L", "1 L + 1 mL", "1 min"])(
    "does not use %s as a known usable fill",
    (fill) => {
      expect(plan({ ...requirement, demand: parseQuantity("2 L"), usableCapacity: parseQuantity(fill) })).toEqual({
        plans: [],
        issues: ["pack: need a known positive usable fill limit"],
      });
    },
  );

  it("keeps missing demand and missing assignments distinct from zero demand", () => {
    expect(plan(requirement)).toEqual({ plans: [], issues: ["pack: need a single scaled demand for batch planning"] });
    expect(plan({ ...requirement, demand: parseQuantity("1-2 L") })).toEqual({
      plans: [],
      issues: ["pack: need a single scaled demand for batch planning"],
    });
    expect(plan({ ...requirement, demand: parseQuantity("2 L"), items: [] })).toEqual({
      plans: [],
      issues: ["pack: no equipment assigned for batching"],
    });
    expect(plan({ ...requirement, demand: parseQuantity("0 L") })).toEqual({ plans: [], issues: [] });
  });
});

describe("shopping for capacity-limited operations (#132)", () => {
  function packing(cook: string, volume: string, packed = true) {
    const exp = portion(volume, packed);
    const demand = exp.nodes.find((n) => n.path === "liquid")!.qty!;
    return { cook, exp, capacity: new Map([["pack", { ...requirement, demand }]]) };
  }

  it("counts a partial last batch per Cook before spending pantry stock once", () => {
    const cooks = [packing("first", "2 L"), packing("second", "21/10 L")];
    const pantry = [{ product: liner, qty: parseQuantity("3 {liner}") }];
    const result = shoppingListForCooks(cooks, lib, pantry);
    expect(result.issues).toBeUndefined();
    expect(result.balances.find((b) => b.product === liner)).toMatchObject({
      contributions: [
        { cook: "first", path: "pack", qty: parseQuantity("2 {liner}") },
        { cook: "second", path: "pack", qty: parseQuantity("3 {liner}") },
      ],
      measures: [
        {
          demand: parseQuantity("5 {liner}").terms[0],
          used: parseQuantity("3 {liner}").terms[0],
          need: parseQuantity("2 {liner}").terms[0],
        },
      ],
    });
    expect(result.list.lines.find((l) => l.product === liner)?.totals).toEqual(["2 liners"]);
    expect(result.remaining).toEqual([]);
    expect(shoppingListForCooks(cooks, undefined, pantry)).toEqual(result);
  });

  it("keeps unused stock and reports no missing data for omitted operations", () => {
    const omitted = packing("omitted", "2 L", false);
    const pantry = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    const incomplete = { ...omitted, cook: "incomplete", capacity: new Map([["pack", requirement]]) };
    const result = shoppingListForCooks([omitted, incomplete], lib, pantry);
    expect(result.issues).toBeUndefined();
    expect(result.balances.some((b) => b.product === liner)).toBe(false);
    expect(result.remaining).toEqual(pantry);
  });

  it("reports missing fill and conversion for one Cook while using another Cook's measured state", () => {
    const req: CapacityRequirement = {
      product: stock,
      measured: "after",
      items: ["container-1", "container-2"],
      demand: parseQuantity("2 L"),
      nominalCapacity: parseQuantity("1000 g"),
      perBatch: requirement.perBatch,
    };
    const known = { ...req, usableCapacity: parseQuantity("1000 g"), state: { texture: "thick" } };
    const exp = portion("2 L");
    const result = shoppingListForCooks(
      [
        { cook: "known", exp, capacity: new Map([["pack", known]]) },
        { cook: "unknown", exp, capacity: new Map([["pack", req]]) },
      ],
      lib,
    );
    expect(result.issues).toEqual([
      "unknown: pack: need a known positive usable fill limit",
      `unknown: pack: demand 2 L not comparable with 1000 g for ${stock} in the measured state`,
    ]);
    expect(result.balances.find((b) => b.product === liner)?.contributions).toEqual([
      // 2 L of thick stock weighs 2400 g. Two rounds across two items still need three liners.
      { cook: "known", path: "pack", qty: parseQuantity("3 {liner}") },
    ]);
  });
});

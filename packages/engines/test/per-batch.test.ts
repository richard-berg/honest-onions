import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  FORMAT,
  Implementation,
  type OpNode,
  parseQuantity,
  parseStrictJson,
  rat,
} from "@honestonions/recipe-schema";
import {
  type CookBatchBinding,
  type CookBatchBindings,
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  graphIssues,
  inlineSubRecipe,
  planCapacityBatches,
  planCookBatches,
  resolveEquipment,
} from "../src/core/index.ts";
import {
  type FocusTask,
  displayEdgeAmount,
  focusSteps,
  renderExpansion,
  renderImplementation,
  renderPrint,
  renderShopping,
} from "../src/render/index.ts";
import { recipeIngredients, shoppingList, shoppingListForCooks } from "../src/scale/index.ts";
import { replan, schedule, startPrerequisites, validateTimeline } from "../src/schedule/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const fixtures = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

it("keeps the guava requirement per siphon without inventing a total from the carbonated yield", () => {
  const product = productId("co2-cartridge");
  const exp = expand(fixtures, "guava-alinea");
  const stock = [{ product, qty: parseQuantity("5") }];
  const shopping = shoppingListForCooks([{ cook: "dinner", exp }], fixtures, stock);
  const line = shopping.list.lines.find((l) => l.product === product);
  expect(line).toMatchObject({ totals: [], parts: [] });
  expect(line?.unquantified).toMatchObject([{ path: "soda/co2", text: expect.stringContaining("1 per siphon batch") }]);
  expect(line?.unquantified[0]?.text).toMatch(/total unknown.*usable fill.*conversion.*measured state/);
  expect(shopping.remaining).toEqual(stock);
  expect(shopping.issues).toEqual([expect.stringMatching(/^dinner: soda\/charge: .*usable fill.*conversion/)]);
  expect(shoppingList(exp).lines.find((l) => l.product === product)).toEqual(line);
  expect(recipeIngredients(exp, fixtures).find((l) => l.product === product)).toEqual(line);
  expect(renderShopping(shopping.list, fixtures)).toContain("CO2 cartridge: 1 per siphon batch");
  const soda = fixtures.implementations.get("guava-soda-alinea")!;
  expect(renderImplementation(soda, fixtures)).toContain("1 CO2 cartridge per siphon batch");
  expect(renderExpansion(exp, fixtures)).toContain("1 CO2 cartridge per siphon batch");
  const source = exp.nodes.find((n) => n.path === "soda/co2")!;
  expect(source.node).toMatchObject({ note: "per siphon", qty: "1" });
  expect(source.qty).toBeUndefined();
  expect(displayEdgeAmount(fixtures, { from: source.path }, source)).toBe("1 per siphon batch");

  const req = {
    product: productId("guava-soda"),
    measured: "before" as const,
    nominalCapacity: parseQuantity("1 L"),
    items: ["vessel"],
    perBatch: [],
    demand: parseQuantity("2855 g"),
    outputConversions: soda.outputs.out!.conversions!,
  };
  const unresolved = shoppingListForCooks(
    [{ cook: "dinner", exp, capacity: new Map([["soda/charge", req]]) }],
    fixtures,
    stock,
  );
  expect(unresolved.issues).toEqual([
    "dinner: soda/charge: need a known positive usable fill limit",
    expect.stringMatching(/dinner: soda\/charge: demand 2855 g not comparable with 1 L/),
  ]);
  expect(unresolved.list.lines.find((l) => l.product === product)?.totals).toEqual([]);
  expect(unresolved.remaining).toEqual(stock);
});

const liquid = productId("stock");
const liner = productId("liner");
const tape = productId("tape");
const pack = {
  id: "pack",
  kind: "op",
  technique: techniqueId("pack"),
  in: ["stock", "liner"],
  uses: ["box"],
  text: "Pack {stock} using {liner}.",
};
const input = { id: "liner", kind: "input", product: liner, qty: "1 {liner}", scaling: "fixed", per_batch: "box" };

function portion(extra = {}, op = {}, more: unknown[] = []) {
  return Implementation.parse({
    id: "portion",
    produces: [{ port: "out", product: liquid }],
    params: { volume: { kind: "scale", default: "1 L" } },
    equipment: { box: { type: equipmentId("container") } },
    nodes: [
      { id: "stock", kind: "input", product: liquid, qty: "1 L" },
      { ...input, ...extra },
      { ...pack, ...op },
      ...more,
    ],
    outputs: { out: { from: "pack" } },
  });
}

function packing(volume: string, packed = true, extra = {}, linerProduct = {}) {
  const recipe = portion(extra);
  if (!packed) {
    recipe.nodes.push({
      id: "packing",
      kind: "choice",
      default: "omit",
      options: { include: { inline: ["liner", "pack"], result: "pack" }, omit: { inline: [], result: "stock" } },
    });
    recipe.outputs["out"]!.from = "packing";
  }
  expect(graphIssues(recipe)).toEqual([]);
  const lib = buildLibrary([
    Bundle.parse({
      format: FORMAT,
      implementations: [recipe],
      products: [
        { id: liquid, name: "Stock", slug: "stock" },
        { id: liner, name: "Liner", slug: "liner", ...linerProduct },
      ],
    }),
  ]);
  const exp = expand(lib, recipe.id, { params: { volume } });
  expect(exp.issues).toEqual([]);
  const demand = exp.nodes.find((n) => n.path === "stock")!.qty!;
  const req = {
    product: liquid,
    measured: "after" as const,
    demand,
    items: ["box-1"],
    usableCapacity: parseQuantity("1 L"),
    perBatch: [{ product: tape, qty: parseQuantity("1/4 cm") }],
  };
  return { lib, exp, req, capacity: new Map([["pack", req]]) };
}

describe("explicit batch assignments for a Cook (#132)", () => {
  const box = equipmentId("container");
  const tub = equipmentId("tub");
  const knife = equipmentId("knife");
  const registry = buildEquipmentRegistry([
    { id: box, slug: "container", name: "Container", unattended: true },
    { id: tub, slug: "tub", name: "Tub", unattended: true, satisfies: [box] },
    { id: knife, slug: "knife", name: "Knife", unattended: false },
  ]);
  const kitchen = resolveEquipment(
    {
      format: FORMAT,
      id: "home",
      name: "Home",
      items: [{ type: tub, count: 2, holds: 4, attributes: { volume: "1 L" } }, { type: knife }, { type: tub }],
    },
    registry,
  );
  const assignment = (batch: number, unit = 0, row = 0, fill = "1 L") => ({
    batch,
    row,
    unit,
    usableCapacity: parseQuantity(fill),
  });
  function bind(
    assignments: NonNullable<CookBatchBinding["assignments"]>,
    extra: Partial<CookBatchBinding> = {},
  ): CookBatchBindings {
    return {
      registry,
      kitchen,
      confirmed: true,
      operations: new Map([["pack", { slot: "box", from: "stock", assignments, ...extra }]]),
    };
  }

  it.each([
    ["2 L", [assignment(1), assignment(2)], 2, 2],
    ["21/10 L", [assignment(1), assignment(2), assignment(3)], 3, 3],
    ["2001 mL", [assignment(1), assignment(2, 1), assignment(3, 0, 0, "1000 mL")], 3, 2],
    ["20000000000000001/10000000000000000 L", [assignment(1), assignment(2), assignment(3)], 3, 3],
    ["21/10 L", [assignment(1), assignment(2, 1), assignment(3, 0, 2)], 3, 1],
    ["4 L", [assignment(1), assignment(2), assignment(3), assignment(4, 1)], 4, 3],
  ] as const)(
    "counts liners for %s and keeps repeated uses of an item separate",
    (volume, assignments, count, rounds) => {
      const { exp, lib } = packing(volume);
      const batchBindings = bind(assignments);
      const plan = planCookBatches(exp, lib, batchBindings);
      expect(plan.issues).toEqual([]);
      expect(plan.plans).toMatchObject([{ path: "pack", batches: rat(count), rounds: rat(rounds) }]);
      expect(planCookBatches(exp, lib, bind(assignments.toReversed()))).toEqual(plan);
      const result = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib);
      expect(result.issues).toBeUndefined();
      expect(result.balances.find((line) => line.product === liner)?.contributions).toEqual([
        { cook: "lunch", path: "liner", qty: parseQuantity(String(count) + " {liner}") },
      ]);
    },
  );

  it("checks the same Implementation id in each Cook's pinned library before combining demand", () => {
    const { exp, lib } = packing("2 L");
    const later = portion({ per_batch: "tray" }, { uses: ["tray"] });
    later.equipment = { tray: { type: tub } };
    const library = buildLibrary([{ format: FORMAT, products: [...lib.products.values()], implementations: [later] }]);
    expect(library.issues).toEqual([]);
    const lunch = { cook: "lunch", exp, library: lib, batchBindings: bind([assignment(1), assignment(2)]) };
    const dinner = {
      cook: "dinner",
      exp: expand(library, later.id),
      library,
      batchBindings: bind([assignment(1)], { slot: "tray" }),
    };
    const pantry = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    for (const cooks of [
      [lunch, dinner],
      [dinner, lunch],
    ]) {
      const result = shoppingListForCooks(cooks, cooks[0]!.library, pantry);
      expect(result.issues).toBeUndefined();
      expect(result.list.lines.find((line) => line.product === liner)).toMatchObject({
        totals: ["2 liners"],
        unquantified: [],
      });
    }
  });

  it("keeps assignment details on the Cook and gives shoppers a reason for each unknown total", () => {
    const { exp, lib } = packing("2 L");
    const batchBindings = bind([assignment(1, 0, 0, "500 g")]);
    const result = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib);
    expect(result.issues).toEqual([expect.stringContaining("not comparable with 500 g")]);
    const gap = result.list.lines.find((line) => line.product === liner)?.unquantified[0]?.text;
    expect(gap).toMatch(/1 liner per box batch.*not comparable.*measured state/);
    expect(gap).not.toContain("500 g");
  });

  it("never picks even the sole available container or fills a missing assignment", () => {
    const { exp, lib } = packing("2 L");
    const single = { ...kitchen, items: kitchen.items.slice(2) };
    const pantry = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    for (const bindings of [
      { ...bind([]), operations: new Map() },
      { ...bind([]), operations: new Map([["pack", { slot: "box", from: "stock" }]]) },
      bind([]),
      bind([assignment(1)]),
      bind([assignment(1), assignment(2, 1)]),
    ]) {
      const batchBindings = { ...bindings, kitchen: single };
      const plan = planCookBatches(exp, lib, batchBindings);
      expect(plan.plans).toEqual([]);
      expect(plan.unresolved).toMatchObject([{ input: "liner", qty: parseQuantity("1 {liner}") }]);
      expect(shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib, pantry).remaining).toEqual(pantry);
    }
  });

  it("does not fall back to a list of unchecked item ids when the snapshot is missing", () => {
    const { exp, lib, capacity } = packing("2 L");
    const { kitchen: _missing, ...batchBindings } = bind([assignment(1), assignment(2)]);
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity, batchBindings }], lib);
    expect(result.issues).toEqual([expect.stringMatching(/lunch: pack: .*confirmed equipment snapshot/)]);
    expect(result.list.lines.find((l) => l.product === liner)).toMatchObject({
      totals: [],
      unquantified: [{ path: "liner" }],
    });
  });

  it("takes the scaled draw from the declared slot, even when another slot takes the same equipment", () => {
    const recipe = portion({}, { uses: ["box", "tray"], in: [{ from: "stock", qty: "1/2 L" }, "liner"] });
    recipe.equipment!.tray = { type: box };
    const lib = buildLibrary([{ format: FORMAT, implementations: [recipe] }]);
    const exp = expand(lib, recipe.id, { params: { volume: "4 L" } });
    expect(exp.issues).toEqual([]);
    const assignments = [assignment(1), assignment(2)];
    expect(planCookBatches(exp, lib, bind(assignments)).plans).toMatchObject([
      { demand: parseQuantity("2 L"), batches: rat(2) },
    ]);
    expect(planCookBatches(exp, lib, bind(assignments, { slot: "tray" }))).toMatchObject({
      plans: [],
      unresolved: [{ input: "liner", slot: "box" }],
    });
  });

  it("uses a conversion for the measured input state only after the transform", () => {
    const recipe = portion();
    const stock = recipe.nodes.find((node) => node.kind === "input" && node.id === "stock");
    if (stock?.kind !== "input") throw new Error("missing test input");
    stock.state = { texture: "thick" };
    const facts = new Map([[liquid, [{ state: { texture: "thick" }, qty: "1 L", equals: "1200 g" }]]]);
    const products = [
      { id: liquid, name: "Stock", slug: "stock", state: { texture: { values: ["thin", "thick"] } } },
      { id: liner, name: "Liner", slug: "liner" },
    ];
    const assignments = [assignment(1, 0, 0, "1 kg"), assignment(2, 0, 0, "1 kg")];
    for (const measured of ["before", "after"] as const) {
      stock.measured = measured;
      const lib = buildLibrary([Bundle.parse({ format: FORMAT, products, implementations: [recipe] })], facts);
      const exp = expand(lib, recipe.id);
      expect(exp.issues).toEqual([]);
      const result = planCookBatches(exp, lib, bind(assignments));
      if (measured === "before") expect(result.issues).toEqual([expect.stringMatching(/not comparable/)]);
      else expect(result.plans).toMatchObject([{ demand: parseQuantity("~6/5 kg"), batches: rat(2) }]);
    }
  });

  function packPortion(options: {
    shared?: boolean;
    before?: boolean;
    step?: string;
    override?: string;
    byproduct?: boolean;
  }) {
    const stock = {
      id: "stock",
      kind: "use",
      product: liquid,
      qty: "1 L",
      measured: options.before ? "before" : "after",
      state: { texture: "thick" },
      select: { implementation: "prep" },
      ...(options.step ? { step: options.step } : {}),
    };
    const prep = {
      id: "prep",
      produces: [{ port: "out", product: liquid, state: { texture: "$texture" } }],
      params: {
        volume: { kind: options.before ? "quantity" : "scale", default: "1 L" },
        texture: { kind: "state", of: liquid + ".texture", default: "thin" },
      },
      nodes: [
        { id: "raw", kind: "input", product: liquid, qty: "1 L", measured: "after" },
        ...(options.byproduct ? [{ id: "extra", kind: "input", product: liquid, qty: "1 L" }] : []),
      ],
      outputs: {
        out: { from: "raw", conversions: options.override ? [{ qty: "1 L", equals: options.override }] : [] },
        ...(options.byproduct ? { extra: { from: "extra" } } : {}),
      },
    };
    const recipe = {
      ...portion(),
      nodes: [
        stock,
        input,
        { ...pack, in: [options.byproduct ? "stock.extra" : "stock", "liner"] },
        ...(options.shared
          ? [
              { ...stock, id: "more" },
              { id: "finish", kind: "op", technique: techniqueId("combine"), in: ["pack", "more"], text: "Combine." },
            ]
          : []),
      ],
      outputs: { out: { from: options.shared ? "finish" : "pack" } },
    };
    const products = [
      {
        id: liquid,
        name: "Stock",
        slug: "stock",
        state: { texture: { values: ["thin", "thick"] } },
        conversions: [{ qty: "1 L", equals: "800 g" }],
      },
      { id: liner, name: "Liner", slug: "liner" },
    ];
    const facts = new Map([[liquid, [{ state: { texture: "thick" }, qty: "1 L", equals: "1200 g" }]]]);
    const lib = buildLibrary([Bundle.parse({ format: FORMAT, products, implementations: [prep, recipe] })], facts);
    const exp = expand(lib, recipe.id);
    expect(lib.issues).toEqual([]);
    expect(exp.issues).toEqual([]);
    expect(exp.batches).toHaveLength(options.shared ? 1 : 0);
    const from = exp.nodes.find((n) => n.path === "pack")!.inputs[0]!.from;
    const pantry = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    return (count: number, fill: string) => {
      const assignments = Array.from({ length: count }, (_, i) => assignment(i + 1, 0, 0, fill));
      const batchBindings = bind(assignments, { from });
      const plan = planCookBatches(exp, lib, batchBindings);
      const shopping = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib, pantry);
      if (!plan.plans.length) {
        expect(shopping.remaining).toEqual(pantry);
        expect(shopping.list.lines.find((line) => line.product === liner)).toMatchObject({
          totals: [],
          unquantified: [{ path: "liner" }],
        });
      } else {
        expect(shopping.issues).toBeUndefined();
        expect(shopping.remaining).toEqual([]);
      }
      return plan;
    };
  }

  it.each([
    [{ shared: true }, "~6/5 kg", 2],
    [{ shared: true, override: "2200 g" }, "~11/5 kg", 3],
    [{ override: "2200 g" }, "~11/5 kg", 3],
  ] as const)("converts the selected portion with its output facts and state (%j)", (options, demand, count) => {
    const check = packPortion(options);
    expect(check(1, "1 kg").plans).toEqual([]);
    expect(check(count, "1 kg").plans).toMatchObject([{ demand: parseQuantity(demand), batches: rat(count) }]);
  });

  it("takes only the parent's requested portion when the child rounds up to a whole batch", () => {
    const check = packPortion({ step: "2 L" });
    expect(check(2, "1 L").plans).toEqual([]);
    expect(check(1, "1 L").plans).toMatchObject([{ demand: parseQuantity("1 L"), batches: rat(1) }]);
  });

  it("keeps a before-measure through an alias to a child input measured after preparation", () => {
    const check = packPortion({ before: true });
    expect(check(1, "1 kg").issues).toEqual([expect.stringMatching(/not comparable/)]);
    expect(check(1, "1 L").plans).toMatchObject([{ demand: parseQuantity("1 L") }]);
  });

  it("never borrows the primary demand or a child ingredient quantity for a byproduct", () => {
    const check = packPortion({ byproduct: true });
    expect(check(1, "1 L").plans).toEqual([]);
  });

  it.each(["chill", "chill.out"])("accepts an explicit draw from %s in comparable units only", (from) => {
    const recipe = portion({}, { in: [{ from, qty: "3/4 L" }, "liner"], text: "Pack." }, [
      { id: "chill", kind: "op", technique: techniqueId("chill"), in: ["stock"], text: "Chill.", out: { out: {} } },
    ]);
    const lib = buildLibrary([{ format: FORMAT, implementations: [recipe] }]);
    const exp = expand(lib, recipe.id);
    expect(exp.issues).toEqual([]);
    expect(planCookBatches(exp, lib, bind([assignment(1)], { from })).plans).toMatchObject([
      { demand: parseQuantity("3/4 L"), batches: rat(1) },
    ]);
    const other = bind([assignment(1, 0, 0, "1 kg")], { from });
    expect(planCookBatches(exp, lib, other).issues).toEqual([expect.stringMatching(/not comparable/)]);
  });

  it("does not substitute the guava output yield for an unmeasured input to the charging operation", () => {
    const exp = expand(fixtures, "guava-alinea");
    const bindings = {
      registry,
      kitchen,
      confirmed: true,
      operations: new Map([["soda/charge", { slot: "siphon", from: "soda/chill", assignments: [] }]]),
    };
    const result = planCookBatches(exp, fixtures, bindings);
    expect(result.issues).toEqual([expect.stringMatching(/^soda\/charge: .*scaled input/)]);
    expect(result.plans).toEqual([]);
    expect(result.unresolved).toMatchObject([{ input: "soda/co2", qty: parseQuantity("1"), slot: "siphon" }]);
  });

  it.each([
    ["an unconfirmed template", { ...bind([assignment(1), assignment(2)]), confirmed: false }, /confirmed/],
    [
      "an invalid snapshot",
      { ...bind([assignment(1), assignment(2)]), kitchen: { ...kitchen, issues: ["invalid"] } },
      /confirmed/,
    ],
    ["an incompatible item", bind([assignment(1), assignment(2, 0, 1)]), /cannot serve/],
    ["a missing row", bind([assignment(1), assignment(2, 0, 4)]), /item/],
    ["a place counted by holds", bind([assignment(1), assignment(2, 2)]), /item/],
    ["a negative unit", bind([assignment(1), assignment(2, -1)]), /item/],
    ["a fractional unit", bind([assignment(1), assignment(2, 0.5)]), /item/],
    ["a different slot", bind([assignment(1), assignment(2)], { slot: "tray" }), /slot/],
    ["a consumable as demand", bind([assignment(1), assignment(2)], { from: "liner" }), /demand/],
    ["an unknown draw", bind([assignment(1), assignment(2)], { from: "missing" }), /demand/],
    ["a duplicate batch", bind([assignment(1), assignment(1, 1)]), /batch/],
    ["a noninteger batch", bind([assignment(1), assignment(1.5, 1)]), /batch/],
    ["a skipped number", bind([assignment(1), assignment(3)]), /batch/],
    ["an extra batch", bind([assignment(1), assignment(2), assignment(3)]), /batch/],
    ["only nominal volume", bind([assignment(1), { batch: 2, row: 0, unit: 1 }]), /usable fill/],
    ["an approximate fill", bind([assignment(1), assignment(2, 1, 0, "~1 L")]), /usable fill/],
    ["unequal usable limits", bind([assignment(1), assignment(2, 1, 0, "2 L")]), /usable fill/],
    ["incomparable demand", bind([assignment(1, 0, 0, "1 kg"), assignment(2, 1, 0, "1 kg")]), /not comparable/],
  ] as const)("keeps the written rate and pantry stock for %s", (_, batchBindings, issue) => {
    const { exp, lib } = packing("2 L");
    const stock = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    const result = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib, stock);
    expect(result.issues?.[0]).toMatch(/^lunch: pack: /);
    expect(result.issues?.[0]).toMatch(issue);
    expect(result.list.lines.find((line) => line.product === liner)).toMatchObject({
      totals: [],
      parts: [],
      unquantified: [{ path: "liner", text: expect.stringMatching(/1 liner per box batch.*total unknown/) }],
    });
    expect(result.remaining).toEqual(stock);
  });

  it("checks each Cook before deducting pantry stock and keeps additional requirements per batch", () => {
    const { exp, lib, req } = packing("2 L");
    const known = bind([assignment(1), assignment(2)], { perBatch: req.perBatch });
    const missing = bind([assignment(1)], { perBatch: req.perBatch });
    const result = shoppingListForCooks(
      [
        { cook: "lunch", exp, batchBindings: known },
        { cook: "dinner", exp, batchBindings: missing },
      ],
      lib,
      [{ product: liner, qty: parseQuantity("1 {liner}") }],
    );
    expect(result.issues).toEqual([expect.stringMatching(/^dinner: pack:/)]);
    expect(result.list.lines.find((l) => l.product === liner)).toMatchObject({
      totals: ["1 liner"],
      unquantified: [{ path: "liner" }],
    });
    expect(result.list.lines.find((l) => l.product === tape)).toMatchObject({
      parts: [{ path: "pack", qty: "½ cm" }],
      unquantified: [{ path: "pack" }],
    });
    expect(result.remaining).toEqual([]);
  });

  it("does not need equipment or consumables for a zero draw", () => {
    const recipe = portion({}, { in: [{ from: "stock", qty: "0 L" }, "liner"] });
    const lib = buildLibrary([{ format: FORMAT, implementations: [recipe] }]);
    const exp = expand(lib, recipe.id);
    expect(exp.issues).toEqual([]);
    expect(planCookBatches(exp, lib, bind([]))).toEqual({ plans: [], issues: [] });
  });

  it("keeps an uncertain rounding increment on the liner separate from a known batch count", () => {
    const { exp, lib, req } = packing("1 L", true, { qty: "1/2 {liner}" }, { round_to: "1-2 {liner}" });
    const batchBindings = bind([assignment(1)], { perBatch: req.perBatch });
    const plan = planCookBatches(exp, lib, batchBindings);
    expect(plan.issues).toEqual([expect.stringMatching(/liner.*round/)]);
    expect(plan.plans).toMatchObject([
      { batches: rat(1), consumables: [{ product: tape, qty: parseQuantity("1/4 cm") }] },
    ]);
    expect(plan.unresolved).toMatchObject([{ input: "liner", qty: parseQuantity("1/2 {liner}") }]);
    const pantry = [{ product: liner, qty: parseQuantity("3 {liner}") }];
    const result = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib, pantry);
    expect(result.remaining).toEqual(pantry);
    expect(result.list.lines.find((l) => l.product === liner)).toMatchObject({
      totals: [],
      unquantified: [{ text: expect.stringContaining("½ liner per box batch") }],
    });
  });

  it("ignores bindings for an omitted operation", () => {
    const { exp, lib } = packing("21/10 L", false);
    const batchBindings = bind([assignment(1, 8)]);
    expect(planCookBatches(exp, lib, batchBindings)).toEqual({ plans: [], issues: [] });
    const shopping = shoppingListForCooks([{ cook: "lunch", exp, batchBindings }], lib);
    expect(shopping.issues).toBeUndefined();
    expect(shopping.list.lines.map((l) => l.product)).toEqual([liquid]);
  });
});

describe("recipe consumables per batch", () => {
  it.each([
    ["2 L", 2],
    ["21/10 L", 3],
    ["2001 mL", 3],
  ] as const)("uses the exact demand for %s once", (volume, count) => {
    const { exp, lib, capacity } = packing(volume);
    const plan = planCapacityBatches(exp, lib, capacity);
    expect(plan.issues).toEqual([]);
    expect(plan.plans[0]).toMatchObject({ batches: rat(count), rounds: rat(count) });
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib);
    expect(result.issues).toBeUndefined();
    expect(result.balances.find((b) => b.product === liner)?.contributions).toEqual([
      { cook: "lunch", path: "liner", qty: parseQuantity(String(count) + " {liner}") },
    ]);
    expect(result.list.lines.find((l) => l.product === liner)).toMatchObject({
      totals: [String(count) + " liners"],
      unquantified: [],
    });
    expect(result.balances.find((b) => b.product === tape)?.contributions).toEqual([
      { cook: "lunch", path: "pack", qty: parseQuantity(count === 2 ? "1/2 cm" : "3/4 cm") },
    ]);
  });

  it("respects an explicit amount per operation before pantry deductions, even for concurrent items", () => {
    const { exp, lib, req } = packing("21/10 L", true, { qty: "2 {liner}" });
    const capacity = new Map([["pack", { ...req, items: ["a", "b", "a"], perBatch: [] }]]);
    expect(planCapacityBatches(exp, lib, capacity).plans[0]).toMatchObject({
      batches: rat(3),
      rounds: rat(2),
      consumables: [{ product: liner, qty: parseQuantity("6 {liner}") }],
    });
    const pantry = [{ product: liner, qty: parseQuantity("4 {liner}") }];
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib, pantry);
    expect(result.list.lines.find((l) => l.product === liner)?.totals).toEqual(["2 liners"]);
    expect(result.remaining).toEqual([]);
  });

  it("counts no consumables for a skipped operation or zero demand", () => {
    const pantry = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    const active = packing("2 L");
    const zero = { ...active, capacity: new Map([["pack", { ...active.req, demand: parseQuantity("0 L") }]]) };
    for (const { exp, lib, capacity } of [packing("2 L", false), zero]) {
      const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib, pantry);
      expect(result.issues).toBeUndefined();
      expect(result.list.lines.map((l) => l.product)).toEqual([liquid]);
      expect(result.remaining).toEqual(pantry);
    }
  });

  it("keeps a lower bound explicit when the number of batches is known", () => {
    const { exp, lib, capacity } = packing("2 L", true, { qty: ">=1 {liner}" });
    const pantry = [{ product: liner, qty: parseQuantity("1 {liner}") }];
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib, pantry);
    expect(result.list.lines.find((l) => l.product === liner)).toMatchObject({
      totals: [],
      unquantified: [{ path: "liner", text: "at least 2 liners" }],
    });
    expect(result.remaining).toEqual(pantry);
  });

  it("reports every missing Cook binding for an active declaration", () => {
    const { exp, lib } = packing("2 L");
    const capacity = new Map([["pack", { product: liquid, measured: "after" as const, items: [], perBatch: [] }]]);
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib);
    expect(result.issues).toEqual([
      "lunch: pack: need a single scaled demand for batch planning",
      "lunch: pack: no equipment assigned for batching",
      "lunch: pack: need a known positive usable fill limit",
    ]);
    expect(result.list.lines.find((l) => l.product === liner)).toMatchObject({
      totals: [],
      unquantified: [{ path: "liner", text: expect.stringContaining("1 liner per box batch") }],
    });
  });

  it("rounds whole Product counts for each batch and retains the exact rate", () => {
    const { exp, lib, capacity } = packing("2 L", true, { qty: "3/2 {liner}" }, { round_to: "1 {liner}" });
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib);
    expect(result.list.lines.find((l) => l.product === liner)?.totals).toEqual(["4 liners"]);
    const source = exp.nodes.find((n) => n.path === "liner")!;
    expect(source.qty).toBeUndefined();
    expect(source.perBatch).toEqual({
      slot: "box",
      qty: parseQuantity("2 {liner}"),
      exact: parseQuantity("3/2 {liner}"),
    });
    expect(displayEdgeAmount(lib, { from: source.path }, source)).toBe("2 liners per box batch");
    expect(renderExpansion(exp, lib)).toContain("liner: 1½ liners per box batch, use 2 liners (½ liner more)");
  });

  it("shows every one-sided total or unresolved rate even when two Cooks need the same amount", () => {
    const { exp, lib, capacity } = packing("2 L", true, { qty: ">=1 {liner}" });
    const cooks = ["lunch", "dinner"].map((cook) => ({ cook, exp, capacity }));
    const resolved = shoppingListForCooks(cooks, lib);
    expect(renderShopping(resolved.list, lib)).toContain("at least 2 liners + at least 2 liners");
    const missing = shoppingListForCooks(
      cooks.map(({ cook, exp }) => ({ cook, exp })),
      lib,
    );
    expect(renderShopping(missing.list, lib).match(/at least 1 liner per box batch/g)).toHaveLength(2);
  });

  it("preserves repeated rates while still deduplicating ordinary notes in print and shopping", () => {
    const recipe = portion({}, { in: ["stock", "liner", "lining", "a", "b"] }, [
      { ...input, id: "lining" },
      { id: "a", kind: "input", product: tape },
      { id: "b", kind: "input", product: tape },
    ]);
    const lib = buildLibrary([{ format: FORMAT, implementations: [recipe] }]);
    const exp = expand(lib, recipe.id);
    for (const text of [renderPrint(exp, lib).split("\nMethod")[0]!, renderShopping(shoppingList(exp, lib), lib)]) {
      expect(text.match(/1 liner per box batch \(total unknown/g)).toHaveLength(2);
      expect(text.match(/to taste/g)).toHaveLength(1);
    }
  });

  it("needs no fill limit for zero demand even when the operation draws from different batch slots", () => {
    const recipe = portion({}, { uses: ["box", "tray"], in: ["stock", "liner", "sheet"] }, [
      { ...input, id: "sheet", product: tape, per_batch: "tray", qty: "1 cm" },
    ]);
    recipe.equipment!.tray = { type: equipmentId("tray") };
    expect(graphIssues(recipe)).toEqual([]);
    const lib = buildLibrary([{ format: FORMAT, implementations: [recipe] }]);
    const exp = expand(lib, recipe.id);
    const { req } = packing("2 L");
    const plan = (amount: string) =>
      planCapacityBatches(exp, lib, new Map([["pack", { ...req, demand: parseQuantity(amount), perBatch: [] }]]));
    expect(plan("2 L")).toMatchObject({
      issues: ["pack: cannot use one fill limit for different batch slots"],
      unresolved: [{ product: liner }, { product: tape }],
    });
    expect(plan("0 L")).toEqual({ plans: [], issues: [] });
  });

  function progressive(
    extra = {},
    options: {
      other?: "first" | "last";
      half?: boolean;
      levels?: string[];
      configure?: (child: Implementation, step: OpNode) => void;
    } = {},
  ) {
    const child = portion(extra, {
      text: "Pack {stock} with {liner} until {thickness}.",
    });
    child.produces[0]!.state = { thickness: "$thickness" };
    child.params.thickness = { kind: "state", of: `${liquid}.thickness`, default: "thick" };
    if (options.half) child.params.volume = { kind: "scale", default: "1 L", step: "1 L" };
    const other = productId("sauce");
    if (options.other) {
      const another = { kind: "state" as const, of: `${other}.thickness`, default: "thin" };
      child.params = options.other === "first" ? { another, ...child.params } : { ...child.params, another };
    }
    options.configure?.(
      child,
      child.nodes.find((n) => n.kind === "op")!,
    );
    const levels = options.levels ?? ["thin", "thick"];
    const ids = options.levels ? levels.map((_, i) => `share${i}`) : levels;
    const parent = Implementation.parse({
      id: "pair",
      produces: [{ port: "out", product: liquid }],
      params: {},
      nodes: [
        ...levels.map((thickness, index) => ({
          id: ids[index],
          kind: "use",
          product: liquid,
          state: { thickness },
          qty: options.half ? "1/2 L" : "1 L",
          measured: "after",
          select: { implementation: child.id },
        })),
        { id: "serve", kind: "op", technique: techniqueId("combine"), in: ids, text: "Serve." },
      ],
      outputs: { out: { from: "serve" } },
    });
    const lib = buildLibrary([
      Bundle.parse({
        format: FORMAT,
        implementations: [child, parent],
        products: [
          {
            id: liquid,
            name: "stock",
            slug: "stock",
            state: { thickness: { values: levels, progressive: true } },
          },
          { id: liner, name: "liner", slug: "liner" },
          { id: productId("water"), name: "water", slug: "water" },
          { id: other, name: "sauce", slug: "sauce", state: { thickness: { values: ["thin", "thick"] } } },
        ],
      }),
    ]);
    const exp = expand(lib, parent.id);
    expect(exp.issues).toEqual([]);
    return { exp, lib, child };
  }

  it.each([true, false])("keeps equipment-only setup separate (other Product also referenced %s)", (other) => {
    const { exp } = progressive(
      {},
      {
        other: "last",
        configure(child, step) {
          child.nodes.unshift({
            id: "set",
            kind: "op",
            technique: techniqueId("set"),
            uses: ["box"],
            text: "Set for {thickness}.",
          });
          step.text = other ? "Pack {stock} with {liner} at {another}." : "Pack {stock} with {liner}.";
          step.after = ["set"];
        },
      },
    );
    expect(exp.batches).toEqual([]);
    for (const portion of ["thin", "thick"]) {
      expect(exp.nodes.find((n) => n.path === `${portion}/pack`)?.after).toEqual([`${portion}/set`]);
    }
  });

  it("does not take a share of the stock from a step that draws only utility water", () => {
    const { exp } = progressive(
      {},
      {
        configure(child, step) {
          child.nodes.unshift(
            { id: "water", kind: "input", product: productId("water"), utility: true },
            {
              id: "rinse",
              kind: "op",
              technique: techniqueId("rinse"),
              uses: ["box"],
              in: ["water"],
              text: "Rinse for {thickness}.",
            },
          );
          step.text = "Pack {stock} with {liner}.";
          step.after = ["rinse"];
        },
      },
    );
    expect(exp.batches).toEqual([]);
  });

  it("keeps ordinary inputs when separate ops depend on the same dimension of two Products", () => {
    const { exp, lib } = progressive(
      { per_batch: undefined },
      {
        other: "first",
        configure(child, step) {
          child.nodes.unshift({
            id: "reset",
            kind: "op",
            technique: techniqueId("reset"),
            uses: ["box"],
            text: "Reset for {another}.",
          });
          step.after = ["reset"];
        },
      },
    );
    expect(exp.batches).toEqual([]);
    expect(exp.nodes.filter((n) => n.node.id === "pack").map((n) => n.path)).toEqual(["thin/pack", "thick/pack"]);
    expect(shoppingList(exp, lib).lines.find((l) => l.product === liner)?.totals).toEqual(["2 liners"]);
  });

  it.each([
    ["thin.1", "thin%2E1"],
    ["3/4", "3%2F4"],
    ["soft peaks", "soft peaks"],
    ["⅔ crème", "⅔ crème"],
    ["thin#2", "thin%232"],
  ])("keeps the %s share connected and prints the original state in the batch section", (lower, suffix) => {
    const { exp, lib } = progressive({}, { levels: [lower, "thick"] });
    const path = `batch:portion/pack@${suffix}`;
    for (const id of ["share0", "share1"]) {
      expect(exp.nodes.find((n) => n.path === id)?.inputs).toEqual([
        { from: id === "share0" ? path : "batch:portion/pack", qty: parseQuantity("1 L") },
      ]);
    }
    const printed = renderPrint(exp, lib, { sections: new Set(["batch:portion"]) });
    const method = printed.split("\nMethod")[1]!;
    expect(method).toContain("stock (shared batch)");
    expect(method).toContain(`with 1 liner per box batch until ${lower}.`);
    expect(method.indexOf("Pack ")).toBeLessThan(method.indexOf("Take out "));
    expect(printed).toContain("1 liner per box batch (total unknown");
  });

  it("distinguishes delimiters in state names from literal escape sequences in the same batch", () => {
    const lower = ["thin.1", "thin%2E1", "3/4", "3%2F4"];
    const { exp, lib } = progressive({}, { levels: [...lower, "thick"] });
    const ops = exp.nodes.filter((n) => n.node.id === "pack");
    expect(ops.map((n) => n.state.thickness)).toEqual([...lower, "thick"]);
    expect(new Set(ops.map((n) => n.path)).size).toBe(lower.length + 1);
    for (const [i, op] of ops.entries()) {
      expect(exp.nodes.find((n) => n.path === `share${i}`)?.inputs[0]?.from).toBe(op.path);
    }
    expect(shoppingList(exp, lib).lines.find((l) => l.product === liner)?.unquantified).toHaveLength(lower.length + 1);
  });

  it("keeps the thin+1 step separate from the first addition to thin", () => {
    const { exp, lib, child } = progressive(
      {},
      {
        levels: ["thin", "thin+1", "thick"],
        configure(_child, step) {
          step.in = ["stock", { from: "liner", interject: { at: "30 s" } }];
          step.time = {
            attention: "passive",
            duration: { by: "thickness", thin: "1 min", "thin+1": "3 min", thick: "6 min" },
          };
        },
      },
    );
    expect([...lib.issues, ...graphIssues(child)]).toEqual([]);
    const last = "batch:portion/pack";
    const thin = last + "@thin";
    const next = last + "@thin+1";
    const plan = schedule(exp, lib);
    expect(plan.tasks).toMatchObject([
      { node: thin, additions: [{ from: "batch:portion/liner", at: -330 }] },
      { node: next, additions: [{ from: "batch:portion/liner", at: -270 }] },
      { node: last, additions: [{ from: "batch:portion/liner", at: -150 }] },
      { node: "serve" },
    ]);
    expect(validateTimeline(exp, lib, plan)).toEqual([]);
    const required = startPrerequisites(exp, lib, plan);
    expect(required.get(next)).toEqual([thin]);
    expect(required.get(last)).toContain(next);
    const replay = replan(exp, lib, plan, {
      now: -300,
      done: [{ node: thin, start: -370, end: -310 }],
      running: [{ node: next, start: -310 }],
    });
    expect(replay.tasks).toMatchObject([
      { node: thin, start: -370, end: -310, additions: [{ from: "batch:portion/liner", at: -340, cost: 15 }] },
      { node: next, start: -310, end: -190, additions: [{ from: "batch:portion/liner", at: -280, cost: 15 }] },
      { node: last, start: -180, end: 0, additions: [{ from: "batch:portion/liner", at: -150, cost: 15 }] },
      { node: "serve" },
    ]);
    expect(replay.issues).toEqual([]);
    expect(validateTimeline(exp, lib, replay)).toEqual([]);

    // A saved Cook that lost the middle step still needs it before the batch can continue.
    const incomplete = { ...plan, tasks: plan.tasks.filter((t) => t.node !== next) };
    expect(validateTimeline(exp, lib, incomplete)).toEqual([next + ": missing task"]);
    expect(startPrerequisites(exp, lib, incomplete).get(last)).toContain(next);
    expect(replan(exp, lib, incomplete, { now: 0, done: [], running: [] }).issues).toContain(next + ": missing task");
  });

  it("counts each active progressive operation, including the one on the remaining share", () => {
    const { exp, lib } = progressive();
    const { req } = packing("2 L");
    const path = "batch:portion/pack";
    const capacity = new Map([
      [`${path}@thin`, req],
      [path, { ...req, demand: parseQuantity("1 L") }],
    ]);
    const result = shoppingListForCooks([{ cook: "lunch", exp, capacity }], lib);
    expect(result.issues).toBeUndefined();
    expect(result.list.lines.find((l) => l.product === liner)?.totals).toEqual(["3 liners"]);
    expect(exp.nodes.find((n) => n.path === path)?.inputs).toEqual([
      { from: `${path}@thin`, qty: "remainder" },
      { from: "batch:portion/liner" },
    ]);
    const unresolved = shoppingListForCooks([{ cook: "lunch", exp }], lib);
    expect(unresolved.list.lines.find((l) => l.product === liner)?.unquantified).toHaveLength(2);
  });

  it("shows per-batch equivalents on both progressive steps", () => {
    const { exp, lib } = progressive({ equivalent: { qty: "2 g" } });
    const source = exp.nodes.find((n) => n.path === "batch:portion/liner")!;
    expect(source.sharedPool).toBeUndefined();
    const tasks = ["batch:portion/pack@thin", "batch:portion/pack"].map((node, i): FocusTask => ({
      kind: "step",
      node,
      start: i * 30,
      end: (i + 1) * 30,
      load: 100,
      resources: [],
    }));
    const steps = focusSteps({ tasks }, exp, lib);
    expect(steps).toHaveLength(2);
    for (const step of steps) expect(step.text).toContain("1 liner (2 g) per box batch");
  });

  it("allows a separate op to wait for the liner without consuming it again", () => {
    const waiting = { id: "wait", kind: "op", technique: techniqueId("wait"), after: ["liner"], text: "Wait." };
    expect(graphIssues(portion({}, {}, [waiting]))).toEqual([]);
    expect(graphIssues(portion({}, { in: ["stock"] }, [waiting]))).toEqual([
      expect.stringMatching(/^portion\/liner: per_batch/),
    ]);
    expect(graphIssues(portion({}, {}, [{ ...waiting, in: ["liner"] }]))).toEqual([
      expect.stringMatching(/^portion\/liner: per_batch/),
    ]);
  });

  it("rejects missing slots and ambiguous or partial draws", () => {
    for (const recipe of [
      portion({ per_batch: "tray" }),
      portion({}, { in: ["stock"] }),
      portion({}, { in: ["stock", { from: "liner", qty: "1 {liner}" }] }),

      portion({}, {}, [{ ...pack, id: "again" }]),
    ])
      expect(graphIssues(recipe)).toEqual([expect.stringMatching(/^portion\/liner: per_batch/)]);
  });

  it("renames the batch slot when inlining into a parent with a different box", () => {
    const child = portion();
    const parent = Implementation.parse({
      id: "parent",
      produces: child.produces,
      params: {},
      equipment: { box: { type: equipmentId("other") } },
      nodes: [
        {
          id: "soup",
          kind: "use",
          product: liquid,
          qty: "2 L",
          measured: "after",
          select: { implementation: child.id },
        },
      ],
      outputs: { out: { from: "soup" } },
    });
    const lib = buildLibrary([{ format: FORMAT, implementations: [child, parent] }]);
    const result = inlineSubRecipe(parent, "soup", lib);
    expect(result.nodes.find((n) => n.id === "liner")).toMatchObject({ qty: "1 {liner}", per_batch: "soup_box" });
  });
});

import { Bundle, FORMAT, parseQuantity, rat } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import {
  type ExpandOptions,
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  graphIssues,
  planCookBatches,
  resolveEquipment,
  singleStepDemand,
} from "../src/core/index.ts";
import { shoppingListForCooks } from "../src/scale/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const stock = productId("stock");
const soup = productId("soup");
const liner = productId("liner");
const box = equipmentId("container");
const registry = buildEquipmentRegistry([{ id: box, slug: "container", name: "Container", unattended: true }]);
const kitchen = resolveEquipment({ format: FORMAT, id: "home", name: "Home", items: [{ type: box }] }, registry);
const products = [
  { id: stock, slug: "stock", name: "Stock", conversions: [{ qty: "1 L", equals: "800 g" }] },
  { id: soup, slug: "soup", name: "Soup" },
  { id: liner, slug: "liner", name: "Liner" },
];
const pool = { id: "pool", kind: "input", product: stock, qty: "3 L" };
const lining = { id: "liner", kind: "input", product: liner, qty: "1 {liner}", scaling: "fixed", per_batch: "box" };
const pack = { id: "pack", kind: "op", technique: techniqueId("pack"), uses: ["box"], text: "Pack." };
const chill = { id: "chill", kind: "op", technique: techniqueId("chill"), text: "Chill." };
const discard = { id: "rest", kind: "discard", in: [{ from: "pool", qty: "remainder" }] };
const recipe = {
  id: "meal",
  produces: [{ port: "out", product: stock }],
  params: { volume: { kind: "scale", default: "1 L" }, temperature: { kind: "state", default: "warm" } },
  equipment: { box: { type: box } },
  outputs: { out: { from: "pack" } },
};

/** One confirmed container. Unknown demand must leave both the rate and all three liners untouched. */
function checkDraw(
  implementations: unknown[],
  path: string,
  from: string,
  options: {
    demand?: string;
    count?: number;
    volume?: string;
    missingPin?: boolean;
    expansionIssue?: string;
    fill?: string;
    products?: unknown[];
    picks?: Pick<ExpandOptions, "select" | "choose" | "params" | "trim">;
  } = {},
) {
  const { demand, count = 1, volume = "1 L", missingPin = false, fill = "1 L" } = options;
  const bundle = Bundle.parse({ format: FORMAT, products: options.products ?? products, implementations });
  expect(bundle.implementations.flatMap(graphIssues)).toEqual([]);
  const lib = buildLibrary([bundle]);
  const exp = expand(lib, "meal", { params: { volume }, ...options.picks });
  expect(lib.issues).toEqual(missingPin ? ["meal/pool: unknown implementation missing"] : []);
  const issue = options.expansionIssue ?? (missingPin ? "pool: missing: unknown implementation missing" : undefined);
  expect(exp.issues).toEqual(issue ? [issue] : []);
  const assignments = Array.from({ length: count }, (_, i) => ({
    batch: i + 1,
    row: 0,
    unit: 0,
    usableCapacity: parseQuantity(fill),
  }));
  const batchBindings = {
    registry,
    kitchen,
    confirmed: true,
    operations: new Map([[path, { slot: "box", from, assignments }]]),
  };
  const pantry = [{ product: liner, qty: parseQuantity("3 {liner}") }];
  const plan = planCookBatches(exp, lib, batchBindings);
  const shopping = shoppingListForCooks([{ cook: "dinner", exp, batchBindings }], lib, pantry);
  const line = shopping.list.lines.find((l) => l.product === liner);
  if (demand) {
    expect(plan.issues).toEqual([]);
    expect(plan.plans).toMatchObject([{ path, demand: parseQuantity(demand), batches: rat(count) }]);
    expect(shopping.issues).toBeUndefined();
    expect(line?.unquantified).toEqual([]);
    expect(shopping.remaining).toEqual([
      { product: liner, qty: parseQuantity(count === 1 ? "2 {liner}" : "1 {liner}") },
    ]);
  } else {
    expect(plan.plans).toEqual([]);
    expect(plan.unresolved).toMatchObject([{ product: liner, qty: parseQuantity("1 {liner}") }]);
    expect(shopping.issues).toEqual([expect.stringContaining("dinner: " + path)]);
    expect(line).toMatchObject({
      parts: [],
      totals: [],
      unquantified: [{ text: expect.stringContaining("1 liner per box batch") }],
    });
    expect(shopping.remaining).toEqual(pantry);
  }
}

describe("the scale of a batch draw (#132)", () => {
  const one = { ...pool, qty: "1 L" };
  const fixed = { ...one, scaling: "fixed" };
  const packed = { ...pack, in: ["pool", "liner"] };
  const root = { ...recipe, nodes: [one, lining, packed] };
  const child = { ...root, id: "prep" };
  const use = {
    id: "portion",
    kind: "use",
    product: stock,
    measured: "after",
    qty: "1-2 L",
    select: { implementation: "prep" },
  };
  const parent = { ...recipe, nodes: [use], outputs: { out: { from: "portion" } } };

  it.each(["1-2 L", ">=1 L", "<=1 L"])("does not count a linear input using the lower end of %s", (volume) => {
    checkDraw([root], "pack", "pool", { volume });
    checkDraw([{ ...parent, nodes: [{ ...use, qty: volume }] }, child], "portion/pack", "portion/pool");
    const independent = { ...root, nodes: [fixed, lining, packed] };
    checkDraw([independent], "pack", "pool", { volume, demand: "1 L" });
    checkDraw([parent, { ...independent, id: "prep" }], "portion/pack", "portion/pool", { demand: "1 L" });
  });

  it("requires a single scale default and a single whole-step size", () => {
    const point = { ...parent, nodes: [{ ...use, qty: "1 L" }] };
    for (const scale of [{ default: "1-2 L" }, { default: "1 L", step: "1-2 L" }]) {
      const params = { volume: { kind: "scale", ...scale } };
      checkDraw([{ ...root, params }], "pack", "pool");
      checkDraw([point, { ...child, params }], "portion/pack", "portion/pool");
    }
    const params = { volume: { kind: "scale", default: "1-2 L" } };
    checkDraw([{ ...root, params }], "pack", "pool", { picks: { params: {} } });
  });

  it.each([
    { kind: "scale", measures: "output" },
    { kind: "quantity", measures: "output" },
    { kind: "scale", measures: "input" },
    { kind: "quantity", measures: "input" },
  ])("checks the default demand and step without overrides (%j)", (param) => {
    for (const scale of [{ default: "1-2 L" }, { default: "1 L", step: "1-2 L" }]) {
      const meal = { ...root, params: { volume: { ...param, ...scale } } };
      const picks = { params: {} };
      checkDraw([meal], "pack", "pool", { picks });
      checkDraw([{ ...meal, nodes: [fixed, lining, packed] }], "pack", "pool", { picks, demand: "1 L" });
    }
  });

  it("checks the actual parameter of a rate or reference, including its step", () => {
    const guests = { kind: "quantity", default: "1 {guest}", step: "1-2 {guest}" };
    const meal = { ...root, params: { ...root.params, guests } };
    const rate = { ...one, qty: "1 L per {guest}" };
    const ref = { ...one, qty: "$guests" };
    checkDraw([{ ...meal, nodes: [rate, lining, packed] }], "pack", "pool");
    checkDraw([{ ...meal, nodes: [ref, lining, packed] }], "pack", "pool", { fill: "1 {guest}" });
    checkDraw([meal], "pack", "pool", { demand: "1 L" });
  });

  it.each(["0 L", "0-2 L"])("reports a child scale with no usable divisor (%s)", (value) => {
    const params = { volume: { kind: "quantity", measures: "output", default: value } };
    const requested = { ...use, qty: "1 L" };
    const meal = { ...root, nodes: [requested, lining, { ...packed, in: ["portion", "liner"] }] };
    checkDraw([meal, { ...child, params }], "pack", "portion", {
      expansionIssue: `portion: prep: volume ${value} cannot establish a scale factor`,
    });
  });

  it("does not lose uncertainty through rounding and nesting", () => {
    const rounded = { ...use, qty: "1/2-2 L", step: "1 L" };
    const outer = { ...parent, nodes: [rounded] };
    const middle = { ...parent, id: "prep", nodes: [{ ...use, qty: "1 L", select: { implementation: "inner" } }] };
    checkDraw([outer, middle, { ...child, id: "inner" }], "portion/portion/pack", "portion/portion/pool");
  });

  it("checks the selected conversion, including both sides and chained facts, before scaling", () => {
    const meal = { ...parent, nodes: [{ ...use, qty: "1 kg" }] };
    const output = (conversions: unknown[]) => ({ ...child, outputs: { out: { from: "pack", conversions } } });
    for (const facts of [
      [{ qty: "1-2 L", equals: "1 kg" }],
      [{ qty: "1 L", equals: ">=1 kg" }],
      [{ qty: "1 L + 500 mL", equals: "1 kg" }],
    ])
      checkDraw([meal, output(facts)], "portion/pack", "portion/pool");
    const named = { ...parent, nodes: [{ ...use, qty: "1 {jar}" }] };
    checkDraw([named, output([{ qty: "1 {jar}", equals: "800-900 g" }])], "portion/pack", "portion/pool");
    checkDraw([meal, output([{ qty: "1 L", equals: "1 kg" }])], "portion/pack", "portion/pool", { demand: "~1 L" });
    checkDraw([meal, child], "portion/pack", "portion/pool", { demand: "~5/4 L", count: 2 });
  });

  it.each([
    ["2 L", "2 L"],
    ["~2 L", "~2 L"],
    ["1600 g", "~2 L"],
  ])("keeps the precision of a nested operation's yield for %s", (qty, demand) => {
    const meal = { ...parent, nodes: [{ ...use, qty }] };
    const made = { ...chill, in: ["pool"], out: { stock: { qty: "1 L" } } };
    const draw = { ...pack, in: ["chill.stock"] };
    const prep = { ...child, nodes: [one, made, draw] };
    const lib = buildLibrary([Bundle.parse({ format: FORMAT, products, implementations: [meal, prep] })]);
    const exp = expand(lib, "meal");
    expect(exp.issues).toEqual([]);
    const step = exp.nodes.find((n) => n.path === "portion/pack")!;
    expect(singleStepDemand(exp, lib, step)).toEqual(qty === "2 L" ? parseQuantity("2 L") : undefined);

    // A point estimate can still count batches with a known usable fill.
    const lined = { ...prep, nodes: [one, made, lining, { ...draw, in: ["chill.stock", "liner"] }] };
    checkDraw([meal, lined], "portion/pack", "portion/chill.stock", { demand, count: 2 });
  });

  it("checks a converted use step and a ranged step even if rounding returned a single value", () => {
    const outputs = { out: { from: "pack", conversions: [{ qty: "1-2 L", equals: "1 kg" }] } };
    for (const step of ["1 kg", "1-2 L"]) {
      const meal = { ...parent, nodes: [{ ...use, qty: "1 L", step }] };
      checkDraw([meal, { ...child, outputs }], "portion/pack", "portion/pool");
      checkDraw([meal, { ...child, outputs }], "portion/pack", "portion/pool", {
        demand: "1 L",
        picks: { trim: true },
      });
    }
  });

  it("checks the denominator of a rate without blocking an unrelated input", () => {
    const params = { ...root.params, guests: { kind: "quantity", default: "1-2 {guest}" } };
    const rate = { ...one, qty: "1 L per {guest}" };
    checkDraw([{ ...root, params, nodes: [rate, lining, packed] }], "pack", "pool");
    checkDraw([{ ...root, params }], "pack", "pool", { demand: "1 L" });
  });

  it("keeps uncertain claims on fixed pools, operations and operation yields unresolved", () => {
    const opts = { volume: "1-2 L" };
    const draw = { from: "pool", qty: "1 L" };
    const direct = { ...packed, in: [draw, "liner"] };
    const pass = { ...chill, in: [draw] };
    const made = { ...pass, in: ["pool"], out: { stock: { qty: "1 L" } } };
    const after = { ...packed, in: ["chill", "liner"] };
    checkDraw([{ ...root, nodes: [fixed, lining, direct] }], "pack", "pool", opts);
    checkDraw([{ ...root, nodes: [fixed, pass, lining, after] }], "pack", "chill", opts);
    checkDraw([{ ...root, nodes: [fixed, made, lining, after] }], "pack", "chill", opts);
  });

  it("keeps the scale of a parent binding separate from the child's scale", () => {
    const open = { id: "pool", kind: "input", open: true, product: stock };
    const sub = { ...child, nodes: [open, lining, packed] };
    for (const binding of [
      { product: stock, qty: "1 L" },
      { from: "pool", qty: "1 L" },
    ]) {
      const meal = { ...parent, nodes: [fixed, { ...use, bind: { pool: binding } }] };
      checkDraw([meal, sub], "portion/pack", "portion/pool", { demand: "1 L" });
      checkDraw([meal, sub], "portion/pack", "portion/pool", { volume: "1-2 L" });
    }
  });
});

describe("Product rounding before batch planning (#132)", () => {
  const fill = "1 {bottle}";
  const half = "1/2 {bottle}";
  const packed = { ...pack, in: ["pool", "liner"] };
  const meal = (qty: string) => ({ ...recipe, nodes: [{ ...pool, qty }, lining, packed] });
  const inherited = (round_to: string, own?: string) => [
    { ...products[0], is_a: [soup], ...(own ? { round_to: own } : {}) },
    { ...products[1], round_to },
    products[2],
  ];

  it.each(["1-2 {bottle}", "<=1 {bottle}", "1 {bottle} + 1 {bottle}", "1 g + 1 {bottle}", "0 {bottle}"])(
    "checks a matching increment even if rounding to its lower end changed nothing (%s)",
    (round_to) => {
      const direct = products.map((p) => (p.id === stock ? { ...p, round_to } : p));
      checkDraw([meal(half)], "pack", "pool", { products: direct, fill });
      checkDraw([meal(fill)], "pack", "pool", { products: inherited(round_to), fill });
    },
  );

  it("uses the nearest applicable increment and preserves the original range before rounding", () => {
    const uncertain = "1-2 {bottle}";
    checkDraw([meal(half)], "pack", "pool", { products: inherited(uncertain, fill), fill, demand: fill });
    checkDraw([meal("1 L")], "pack", "pool", { products: inherited(uncertain), demand: "1 L" });
    checkDraw([meal(fill)], "pack", "pool", { products: inherited("1 g + 1 L"), fill, demand: fill });
    checkDraw([meal("1/2-1 {bottle}")], "pack", "pool", { products: inherited(fill), fill });
  });

  it("checks computed counts through rates, and a selected choice", () => {
    const opts = { products: inherited("1-2 {bottle}"), fill };
    const guests = { kind: "quantity", default: "1 {guest}" };
    const rate = { ...meal("1/2 {bottle} per {guest}"), params: { ...recipe.params, guests } };
    checkDraw([rate], "pack", "pool", opts);

    const named = { product: stock, qty: half };
    const choice = { id: "pool", kind: "choice", default: "buy", options: { buy: named, none: {} } };
    const nodes = [choice, lining, packed];
    checkDraw([{ ...recipe, nodes }], "pack", "pool", opts);
  });

  it("does not let a made use replace a bound purchase rounded with an uncertain increment", () => {
    const child = {
      ...recipe,
      id: "prep",
      params: { bottles: { kind: "scale", default: fill } },
      nodes: [{ id: "supply", kind: "input", product: stock, open: true }],
      outputs: { out: { from: "supply" } },
    };
    const purchase = { product: stock, qty: half };
    const use = {
      id: "pool",
      kind: "use",
      product: stock,
      measured: "after",
      qty: fill,
      select: { implementation: "prep" },
      bind: { supply: purchase },
    };
    const parent = { ...recipe, nodes: [use, lining, packed] };
    checkDraw([parent, child], "pack", "pool/supply", { products: inherited("1-2 {bottle}"), fill });
    checkDraw([parent, child], "pack", "pool/supply", { products: inherited(fill), fill, demand: fill });
  });
});

describe("batch demand from a parent's binding (#132)", () => {
  const open = { id: "stock", kind: "input", open: true, product: stock, measured: "after" };
  const child = (qty?: string) => ({
    ...recipe,
    id: "packed",
    nodes: [open, lining, { ...pack, in: [qty ? { from: "stock", qty } : "stock", "liner"] }],
  });
  const parent = (
    inputs: unknown[],
    binding: { from: string; qty?: string } | { product: string; qty: string },
    implementation = "packed",
  ) => ({
    ...recipe,
    nodes: [
      ...inputs,
      {
        id: "portion",
        kind: "use",
        product: stock,
        qty: "1 L",
        measured: "after",
        select: { implementation },
        bind: { stock: binding },
      },
    ],
    outputs: { out: { from: "portion" } },
  });
  const path = "portion/pack";
  const from = "portion/stock";
  const half = { from: "pool", qty: "1/2 L" };

  it("uses the parent allocation for a whole draw and the child's quantity for a smaller draw", () => {
    const meal = parent([pool, discard], half);
    checkDraw([meal, child()], path, from, { demand: "1/2 L" });
    checkDraw([meal, child("1/4 L")], path, from, { demand: "1/4 L" });
    checkDraw([meal, child("1 L")], path, from);
  });

  it("checks the purchased allocation before counting a child draw", () => {
    const meal = parent([], { product: stock, qty: "1 L" });
    checkDraw([meal, child("500 mL")], path, from, { demand: "1/2 L" });
    checkDraw([meal, child("2 L")], path, from, { count: 2 });
    checkDraw([meal, child("10000000000000001/10000000000000000 L")], path, from, { count: 2 });
    checkDraw([parent([], { product: stock, qty: "remainder" }), child("1/2 L")], path, from);
  });

  it("checks the allocation against the parent's source before any smaller child draw", () => {
    const small = { ...pool, qty: "1 L" };
    const take = { from: "pool", qty: "2 L" };
    const meal = parent([small], take);
    checkDraw([meal, child()], path, from, { count: 2 });
    checkDraw([meal, child("1/2 L")], path, from);
    const prep = { ...recipe, id: "prep", nodes: [small], outputs: { out: { from: "pool" } } };
    const selected = { ...small, kind: "use", measured: "after", select: { implementation: "prep" }, step: "5 L" };
    checkDraw([parent([selected], take), child(), prep], path, from, { count: 2 });
    const relay = { ...parent([open], { ...take, from: "stock" }), id: "relay" };
    const nested = parent([], { product: stock, qty: "1 L" }, "relay");
    checkDraw([nested, relay, child("1/2 L")], "portion/" + path, "portion/" + from);
  });

  it("checks the original source through two parent bindings", () => {
    const relay = { ...parent([open], { from: "stock" }), id: "relay" };
    const nested = "portion/portion/";
    const meal = parent([pool, discard], half, "relay");
    checkDraw([meal, relay, child()], nested + "pack", nested + "stock", { demand: "1/2 L" });
  });

  it("never lets an explicit child draw hide an unresolved or unknown parent feed", () => {
    const fixed = child("1/2 L");
    const missing = { ...pool, kind: "use", measured: "after", select: { implementation: "missing" } };
    checkDraw([parent([missing], half), fixed], path, from, { missingPin: true });
    checkDraw([parent([pool], { from: "pool", qty: "remainder" }), fixed], path, from);
    checkDraw([parent([pool], { from: "pool.missing", qty: "1 L" }), fixed], path, from);
  });

  it("keeps the parent's before-measure when the open input is measured after preparation", () => {
    const meal = parent([{ ...pool, measured: "before" }, discard], half);
    checkDraw([meal, child()], path, from, { fill: "1 kg" });
  });

  it("uses a made parent's own portion and conversion when it feeds an open input", () => {
    const prep = {
      ...recipe,
      id: "prep",
      nodes: [pool],
      outputs: { out: { from: "pool", conversions: [{ qty: "1 L", equals: "2200 g" }] } },
    };
    const selected = {
      ...pool,
      kind: "use",
      qty: "1/2 L",
      step: "3 L",
      measured: "after",
      select: { implementation: "prep" },
    };
    const meal = parent([selected], { from: "pool" });
    checkDraw([meal, child(), prep], path, from, { demand: "~11/10 kg", count: 2, fill: "1 kg" });
  });
});

describe("the selected amount and output for a batch draw (#132)", () => {
  const raw = { ...pool, qty: "1 L", measured: "after" };
  const prep = {
    ...recipe,
    id: "prep",
    nodes: [raw, { ...raw, id: "extra" }],
    outputs: {
      out: { from: "pool", conversions: [{ qty: "1 L", equals: "1200 g" }] },
      extra: { from: "extra" },
    },
  };
  const option = { product: stock, qty: "1 L", measured: "after", select: { implementation: "prep" } };
  const selected = { id: "base", kind: "use", ...option, step: "5 L" };
  const meal = (inputs: unknown[], from: string, qty?: string) => ({
    ...recipe,
    nodes: [...inputs, lining, { ...pack, in: [qty ? { from, qty } : from, "liner"] }],
  });

  describe("a child returning its supply unchanged", () => {
    const relay = (source: unknown) => ({
      ...recipe,
      id: "relay",
      produces: [{ port: "out", product: soup }],
      nodes: [source],
      outputs: { out: { from: "supply" } },
    });
    const input = { id: "supply", kind: "input", product: soup, measured: "after", open: true };
    const outer = {
      ...option,
      id: "base",
      kind: "use",
      product: soup,
      qty: "2 L",
      select: { implementation: "relay" },
    };
    const choice = (qty: string) => ({
      id: "supply",
      kind: "choice",
      default: "bought",
      options: { bought: { product: soup, measured: "after", select: { buy: {} }, qty }, none: {} },
    });
    const from = "base/supply";

    it.each(["1/4-1 L", "<=1 L", "50 %", "1 g", "1 {jar}", "1 L + 500 mL"])(
      "requires a comparable allocation in a purchase, a parent feed and a selected choice (%s)",
      (qty) => {
        const buy = { ...outer, bind: { supply: { product: soup, qty } } };
        const feed = { ...outer, bind: { supply: { from: "pool" } } };
        checkDraw([meal([buy], "base"), relay(input)], "pack", from, { count: 2 });
        checkDraw([meal([{ ...raw, product: soup, qty }, feed], "base"), relay(input)], "pack", from, { count: 2 });
        checkDraw([meal([outer], "base"), relay(choice(qty))], "pack", from, { count: 2 });
      },
    );

    it("checks the scaled purchase and rejects a smaller draw that would hide an invalid allocation", () => {
      checkDraw([meal([outer], "base"), relay(choice("1 L"))], "pack", from, { demand: "2 L", count: 2 });
      checkDraw([meal([outer], "base", "1/2 L"), relay(choice("1/4-1 L"))], "pack", from);
      checkDraw([meal([outer], "base"), relay(choice("1 L"))], "pack", from, {
        count: 2,
        picks: { choose: { [from]: "none" } },
      });
    });

    it("does not replace an unquantified purchase with the parent's requested amount", () => {
      const buy = { ...outer, bind: { supply: { product: soup } } };
      checkDraw([meal([buy], "base"), relay(input)], "pack", from, { count: 2 });
    });

    it("cannot turn a bound before-measure into an unrelated amount by returning it unchanged", () => {
      const sub = relay({ ...input, measured: "before" });
      const buy = (qty: string) => ({ ...outer, bind: { supply: { product: soup, qty } } });
      checkDraw([meal([buy("1 g")], "base"), sub], "pack", from, { count: 2 });
      checkDraw([meal([buy("2 L")], "base"), sub], "pack", from, { demand: "2 L", count: 2 });
      const feed = { ...outer, bind: { supply: { from: "pool" } } };
      const amount = { ...raw, product: soup, qty: "1 g", measured: "before" };
      checkDraw([meal([amount, feed], "base"), sub], "pack", from, { count: 2 });
      checkDraw([meal([amount, feed], "base"), relay(input)], "pack", from, { count: 2 });
    });

    it("preserves a returned allocation through another recipe's before-measure", () => {
      const nested = {
        ...relay({ ...input, measured: "before" }),
        id: "nested",
        params: { mass: { kind: "quantity", default: "1 g" } },
      };
      const returned = {
        ...outer,
        id: "supply",
        measured: "before",
        qty: "1 g",
        select: { implementation: "nested" },
        bind: { supply: { product: soup, qty: "1 g" } },
      };
      checkDraw([meal([outer], "base"), relay(returned), nested], "pack", from + "/supply", { count: 2 });
    });

    it("allows a selected output after an actual operation without inferring its yield from the inputs", () => {
      const op = { ...chill, id: "supply", in: ["pool"] };
      const made = { ...relay(op), nodes: [{ ...raw, qty: "1 g" }, op] };
      checkDraw([meal([outer], "base"), made], "pack", from, { demand: "2 L", count: 2 });
    });

    it("compares an after-measure using the available Product facts", () => {
      const sub = { ...relay({ ...input, product: stock }), produces: recipe.produces };
      const draw = (qty: string) =>
        meal([{ ...outer, product: stock, bind: { supply: { product: stock, qty } } }], "base");
      checkDraw([draw("1600 g"), sub], "pack", from, { count: 2, demand: "2 L" });
      checkDraw([draw("1599 g"), sub], "pack", from, { count: 2 });
    });
  });

  it.each([{}, { qty: "2 L" }, { inputs: [] }])("an option with no ingredient cannot supply a draw (%j)", (none) => {
    const options = { none, yes: { product: stock, qty: "2 L" } };
    const choice = { id: "base", kind: "choice", default: "none", options };
    const requested = [meal([choice], "base", "2 L")];
    checkDraw(requested, "pack", "base", { count: 2 });
    checkDraw(requested, "pack", "base", { count: 2, demand: "2 L", picks: { choose: { base: "yes" } } });
  });

  it("supports a measured draw from an unquantified pool or a selected blend", () => {
    const { qty: _qty, ...poolWithoutAmount } = raw;
    checkDraw([meal([poolWithoutAmount], "pool", "2 L")], "pack", "pool", { count: 2, demand: "2 L" });
    const blend = {
      inputs: [
        { product: stock, qty: "1 L" },
        { product: soup, qty: "1 L" },
      ],
    };
    const choice = { id: "base", kind: "choice", default: "yes", options: { yes: blend, none: {} } };
    checkDraw([meal([choice], "base", "2 L")], "pack", "base", { count: 2, demand: "2 L" });
  });

  it.each(["base", "base.out"])("checks the selected portion of %s before using step surplus", (ref) => {
    const from = "base/pool";
    checkDraw([meal([selected], ref, "1/2 L"), prep], "pack", from, { demand: "1/2 L" });
    checkDraw([meal([selected], ref, "2 L"), prep], "pack", from, { count: 2 });
  });

  it("limits a draw to one share even when other portions could cover it", () => {
    const inputs = [selected, { ...selected, id: "other", qty: "2 L" }];
    checkDraw([meal(inputs, "base", "2 L"), prep], "pack", "base", { count: 2 });
    checkDraw([meal(inputs, "base", "500 mL"), prep], "pack", "base", { demand: "1/2 L" });
    checkDraw([meal(inputs, "base.out", "2 L"), prep], "pack", "batch:prep/pool", { count: 2 });
  });

  it("preserves each selected quantity when the outer recipe returns a nested use directly", () => {
    const relay = {
      ...recipe,
      id: "relay",
      nodes: [{ ...selected, qty: "1/2 L" }],
      outputs: { out: { from: "base" } },
    };
    const outer = { ...selected, qty: "2 L", step: "1 L", select: { implementation: "relay" } };
    checkDraw([meal([outer], "base"), relay, prep], "pack", "base/base/pool", { count: 2 });
  });

  it("keeps an open input's allocation when a child returns it directly", () => {
    const relay = {
      ...recipe,
      id: "relay",
      nodes: [{ id: "stock", kind: "input", product: stock, open: true }],
      outputs: { out: { from: "stock" } },
    };
    for (const binding of [
      { from: "pool", qty: "1 L" },
      { product: stock, qty: "1 L" },
    ]) {
      const outer = {
        ...option,
        id: "base",
        kind: "use",
        select: { implementation: "relay" },
        bind: { stock: binding },
      };
      checkDraw([meal([raw, outer], "base"), relay], "pack", "base/stock", { demand: "1 L" });
      checkDraw([meal([raw, { ...outer, qty: "2 L" }], "base"), relay], "pack", "base/stock", { count: 2 });
    }
  });

  it("checks a byproduct's own supply without assigning it a whole draw", () => {
    const small = { ...selected, step: "1 L" };
    const draw = (qty?: string) => meal([small], "base.extra", qty);
    checkDraw([draw("2 L"), prep], "pack", "base/extra", { count: 2 });
    const active = { ...chill, in: ["pool"], out: { strained: { qty: "1 L" } } };
    const sub = { ...prep, nodes: [raw, active], outputs: { ...prep.outputs, extra: { from: "chill.strained" } } };
    checkDraw([draw(), sub], "pack", "base/chill.strained");
    checkDraw([draw("1/2 L"), sub], "pack", "base/chill.strained", { demand: "1/2 L" });
    checkDraw([draw("2 L"), sub], "pack", "base/chill.strained", { count: 2 });
    const invalid = { ...sub, outputs: { ...sub.outputs, extra: { from: "chill.missing" } } };
    checkDraw([draw("1/2 L"), invalid], "pack", "base/chill.missing");
  });

  it("checks a different measure with the selected output's own conversion", () => {
    const draw = (qty: string) => [meal([selected], "base", qty), prep];
    checkDraw(draw("1200 g"), "pack", "base/pool", { demand: "6/5 kg", fill: "1 kg", count: 2 });
    checkDraw(draw("1201 g"), "pack", "base/pool", { fill: "1 kg", count: 2 });
    checkDraw([meal([raw], "pool", "801 g")], "pack", "pool", { fill: "1 kg" });
  });

  it("does not apply the output's conversion to a before-measure inside the preparation", () => {
    const sub = { ...prep, nodes: [{ ...raw, qty: "800 g", measured: "before" }], outputs: { out: prep.outputs.out } };
    checkDraw([meal([{ ...selected, step: "1 L" }], "base"), sub], "pack", "base/pool", {
      demand: "~6/5 kg",
      fill: "1 kg",
      count: 2,
    });
  });

  it.each([undefined, "1 L"])("cannot buy a made byproduct along with its primary (draw %s)", (qty) => {
    const ref = "base.extra";
    const picks = { select: { [stock]: "buy" } };
    checkDraw([meal([selected], ref, qty), prep], "pack", ref, { picks });
    const choice = {
      id: "base",
      kind: "choice",
      default: "make",
      options: {
        make: option,
        buy: { ...option, select: { buy: {} } },
      },
    };
    checkDraw([meal([choice], ref, qty), prep], "pack", ref, { picks: { choose: { base: "buy" } } });
    checkDraw([meal([choice], ref, "1/2 L"), prep], "pack", "base/extra", { demand: "1/2 L" });
    checkDraw([meal([choice], ref, "1/2 L"), prep], "pack", "base/extra", { fill: "1 kg" });
  });

  it("checks named ports on active and and on qualified input refs", () => {
    const active = { ...chill, in: ["pool"], out: { actual: {} } };
    const draw = (ref: string, step = active) => [meal([raw, step], ref, "3/4 L")];
    checkDraw(draw("chill.actual"), "pack", "chill.actual", { demand: "3/4 L" });
    checkDraw(draw("chill.missing"), "pack", "chill.missing");
    checkDraw(draw("chill.constructor"), "pack", "chill.constructor");
    checkDraw(draw("pool.missing"), "pack", "pool.missing");
  });

  it("checks an explicit draw against a named operation output's scaled quantity", () => {
    const active = { ...chill, in: ["pool"], out: { actual: { qty: "1 L" } } };
    const from = "chill.actual";
    checkDraw([meal([pool, active], from, "2 L")], "pack", from, { count: 2 });
    checkDraw([meal([pool, active], from, "3/4 L")], "pack", from, { volume: "2 L", demand: "3/2 L", count: 2 });
  });
});

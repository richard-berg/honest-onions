import { Bundle, FORMAT, parseQuantity } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  graphIssues,
  planCookBatches,
  resolveEquipment,
} from "../src/core/index.ts";
import { shoppingListForCooks } from "../src/scale/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const liquid = productId("stock");
const liner = productId("liner");
const box = equipmentId("box");
const registry = buildEquipmentRegistry([{ id: box, slug: "box", name: "Box", unattended: true }]);
const kitchen = resolveEquipment({ format: FORMAT, id: "home", name: "Home", items: [{ type: box }] }, registry);
const products = [
  { id: liquid, slug: "stock", name: "Stock", conversions: [{ qty: "1 L", equals: "800 g" }] },
  { id: liner, slug: "liner", name: "Liner" },
];
const recipe = {
  id: "meal",
  produces: [{ port: "out", product: liquid }],
  params: { volume: { kind: "scale", default: "1 L" } },
  equipment: { box: { type: box } },
  outputs: { out: { from: "pack-a" } },
};
const pool = { id: "stock", kind: "input", product: liquid, measured: "after", qty: "1 L" };
const fixed = { ...pool, scaling: "fixed" };
const half = { from: "stock", qty: "1/2 L" };
const op = { kind: "op", technique: techniqueId("pack"), text: "Pack." };
const serve = { ...op, id: "serve" };
const use = { ...pool, kind: "use", select: { implementation: "make" } };
const child = { ...recipe, id: "make", nodes: [pool], outputs: { out: { from: "stock" } } };

function pack(id: string, draw: unknown) {
  return [
    { id: "liner-" + id, kind: "input", product: liner, qty: "1 {liner}", scaling: "fixed", per_batch: "box" },
    { ...op, id: "pack-" + id, uses: ["box"], in: [draw, "liner-" + id] },
  ];
}

/** Each assigned step can use one liner. A blocked split must preserve the rate and all affected stock. */
function check(
  nodes: unknown[],
  expected: string[],
  { volume = "1 L", make, separate = false }: { volume?: string; make?: unknown; separate?: boolean } = {},
) {
  const implementations = [{ ...recipe, nodes }, ...(make ? [make] : [])];
  const bundle = Bundle.parse({ format: FORMAT, products, implementations });
  expect(bundle.implementations.flatMap(graphIssues)).toEqual([]);
  const lib = buildLibrary([bundle]);
  const exp = expand(lib, "meal", {
    params: { volume },
    ...(separate ? { choose: { "batch:make": "separate" } } : {}),
  });
  expect(lib.issues).toEqual([]);
  expect(exp.issues).toEqual([]);
  const packing = exp.nodes.filter((step) => step.node.id.startsWith("pack-"));
  const assignments = [{ row: 0, unit: 0, batch: 1, usableCapacity: parseQuantity("1 L") }];
  const operations = new Map(
    packing.map((step) => [step.path, { slot: "box", from: step.inputs[0]!.from, assignments }]),
  );
  const batchBindings = { registry, kitchen, confirmed: true, operations };
  const pantry = [{ product: liner, qty: parseQuantity("4 {liner}") }];
  const plan = planCookBatches(exp, lib, batchBindings);
  const shopping = shoppingListForCooks([{ cook: "meal", exp, batchBindings }], lib, pantry);
  const unresolved = packing.length - expected.length;
  expect(plan.plans.map((p) => p.path)).toEqual(expected);
  expect(plan.issues).toHaveLength(unresolved);
  expect(plan.unresolved ?? []).toHaveLength(unresolved);
  const line = shopping.list.lines.find((l) => l.product === liner);
  expect(line?.unquantified).toHaveLength(unresolved);
  expect(shopping.remaining).toEqual([
    { product: liner, qty: parseQuantity(String(4 - expected.length) + " {liner}") },
  ]);
  return exp;
}

describe("all active draws against the same scaled supply (#132)", () => {
  const both = ["pack-a", "pack-b"];

  it("checks scaled draws against fixed and linearly scaled amounts", () => {
    const split = [...pack("a", half), ...pack("b", half)];
    check([fixed, ...split], both);
    check([fixed, ...split], [], { volume: "2 L" });
    check([pool, ...split], both, { volume: "2 L" });
  });

  it("counts an active sibling without a vessel assignment and measured discards", () => {
    const nodes = [pool, ...pack("a", half)];
    const extra = { ...serve, in: [{ from: "stock", qty: "501 mL" }] };
    check([...nodes, extra], []);
    check(nodes, ["pack-a"]);
    check([...nodes, { id: "rest", kind: "discard", in: extra.in }], []);
    check([...nodes, { id: "rest", kind: "discard", in: [{ from: "stock", qty: "remainder" }] }], ["pack-a"]);
  });

  it.each(["1/4-1 L", "1 {jar}", "50 %", "remainder"])("keeps an uncertain shared draw unresolved (%s)", (qty) => {
    check([pool, ...pack("a", half), { ...serve, in: [{ from: "stock", qty }] }], []);
  });

  it("does not treat an as-needed sibling or an unmeasured shared output as a known total", () => {
    check([pool, ...pack("a", half), { ...serve, in: [{ from: "stock", as_needed: true }] }], []);
    const draw = { from: "serve", qty: "1/2 L" };
    check([pool, { ...serve, in: ["stock"] }, ...pack("a", draw), ...pack("b", draw)], []);
  });

  it("a zero draw does not compete with a measured draw from one operation", () => {
    const none = { ...op, id: "side", in: [{ from: "serve", qty: "0 L" }] };
    check([pool, { ...serve, in: ["stock"] }, none, ...pack("a", { from: "serve", qty: "1/2 L" })], ["pack-a"]);
  });

  it("charges one parent binding once for all child draws and checks both allocations", () => {
    const open = { kind: "input", id: "stock", product: liquid, open: true, measured: "after" };
    const quarter = { from: "stock", qty: "1/4 L" };
    const make = { ...recipe, id: "make", nodes: [open, ...pack("a", quarter), ...pack("b", quarter)] };
    const prepared = { ...use, id: "portion", bind: { stock: half } };
    const nodes = [pool, prepared, ...pack("a", half)];
    const paths = ["pack-a", "portion/pack-a", "portion/pack-b"];
    check(nodes, paths, { make });
    check(nodes, ["pack-a"], { make: { ...make, nodes: [open, ...pack("a", quarter), ...pack("b", half)] } });
    check([pool, prepared, ...pack("a", { from: "stock", qty: "501 mL" })], [], { make });
  });

  it("checks all consumers of the selected portion including one with a qualified ref", () => {
    const parts = [
      { ...use, id: "a" },
      { ...use, id: "b" },
    ];
    const direct = { from: "a", qty: "1/2 L" };
    const named = { from: "a.out", qty: "1/2 L" };
    const nodes = [...parts, ...pack("a", direct), ...pack("b", named), ...pack("c", "b")];
    check(nodes, ["pack-a", "pack-b", "pack-c"], { make: child });
    check([...nodes, { ...serve, in: [{ ...named, qty: "1 mL" }] }], ["pack-c"], { make: child });
  });

  it("sums after-measures in one unit without rounding", () => {
    const nodes = [pool, ...pack("a", half)];
    check([...nodes, ...pack("b", { from: "stock", qty: "400 g" })], both);
    check([...nodes, ...pack("b", { from: "stock", qty: "4000000000000000001/10000000000000000 g" })], []);
  });

  it("keeps named output budgets independent", () => {
    const split = { ...serve, in: ["stock"], out: { one: { qty: "1 L" }, two: { qty: "1 L" } } };
    const one = { from: "serve.one", qty: "1 L" };
    const two = { from: "serve.two", qty: "1 L" };
    const nodes = [pool, split, ...pack("a", one), ...pack("b", two)];
    check(nodes, both);
    check([...nodes, ...pack("c", one)], ["pack-b"]);
  });

  describe("an operation and its output ports", () => {
    const output = { ...serve, in: ["stock"], out: { liquid: { qty: "1 L" } } };
    const bare = { from: "serve", qty: "1/2 L" };
    const named = { from: "serve.liquid", qty: "1/2 L" };

    it.each(["serve", "serve.liquid"])("checks the same scaled yield for %s", (from) => {
      const source = { ...output, out: { liquid: { qty: "1/2 L" } } };
      check([pool, source, ...pack("a", { from, qty: "1 L" })], []);
      check([pool, source, ...pack("a", { from, qty: "1/2 L" })], ["pack-a"], { volume: "2 L" });
      check([pool, source, ...pack("a", from)], ["pack-a"], { volume: "2 L" });
    });

    it("checks both spellings together even when the second draw has no assignment", () => {
      const split = [pool, output, ...pack("a", bare), ...pack("b", named)];
      check(split, both);
      check([...split, { ...op, id: "taste", in: [{ ...named, qty: "1 mL" }] }], []);
      check([pool, output, ...pack("a", { ...bare, qty: "750 mL" }), ...pack("b", { ...named, qty: "750 mL" })], []);
      const unknown = { ...output, out: { liquid: {} } };
      check([pool, unknown, ...pack("a", bare)], ["pack-a"]);
      check([pool, unknown, ...pack("a", bare), ...pack("b", named)], []);
    });

    it("requires one identifiable draw when a step uses both spellings of one port", () => {
      const [lining] = pack("a", bare);
      const step = { ...op, id: "pack-a", uses: ["box"], in: [bare, named, "liner-a"] };
      check([pool, output, lining, step], []);
    });

    it("does not assign a bare reference to any of several ports", () => {
      const multi = { ...output, out: { ...output.out, extra: { qty: "1 L" } } };
      check([pool, multi, ...pack("a", bare)], []);
      check([pool, multi, ...pack("a", named), ...pack("b", { ...bare, from: "serve.extra" })], both);
      check([pool, multi, ...pack("a", named), { ...op, id: "taste", in: [bare] }], []);
    });

    it("keeps qualified draws when a sibling takes zero or discards the rest", () => {
      const multi = { ...output, out: { ...output.out, extra: { qty: "1 L" } } };
      const nodes = [pool, multi, ...pack("a", named)];
      check([...nodes, { ...op, id: "taste", in: [{ ...bare, qty: "0 L" }] }], ["pack-a"]);
      check([...nodes, { kind: "discard", id: "rest", in: [{ ...bare, qty: "remainder" }] }], ["pack-a"]);
    });

    it.each(["serve", "serve.liquid"])("leaves unsupported yield declarations on %s unresolved", (from) => {
      const source = { ...output, out: { liquid: { qty: "$volume" } } };
      check([pool, source, ...pack("a", { from, qty: "1 L" })], []);
    });

    it("uses the same supply through an open input and a direct sibling", () => {
      const open = { kind: "input", id: "stock", product: liquid, open: true, measured: "after" };
      const make = { ...recipe, id: "make", nodes: [open, ...pack("a", half)] };
      const prepared = { ...use, id: "portion", bind: { stock: { from: "serve" } } };
      const nodes = [pool, output, prepared];
      check([...nodes, ...pack("a", named)], ["pack-a", "portion/pack-a"], { make });
      check([...nodes, ...pack("a", { ...named, qty: "501 mL" })], [], { make });
    });

    it("checks the declared yield when a made recipe returns a bare operation", () => {
      const make = { ...child, nodes: [pool, output], outputs: { out: { from: "serve" } } };
      const paired = [{ ...use, id: "a" }, { ...use, id: "b" }, ...pack("a", "a"), ...pack("b", "b.out")];
      check(paired, both, { make });
      const shortage = { ...output, out: { liquid: { qty: "3/4 L" } } };
      check(paired, [], { make: { ...make, nodes: [pool, shortage] } });
    });
  });

  it("compares the sum of shared portions to the actual return and respects separate makes", () => {
    const make = { ...child, nodes: [fixed] };
    const paired = [{ ...use, id: "a" }, { ...use, id: "b" }, ...pack("a", "a"), ...pack("b", "b")];
    expect(check(paired, [], { make }).batches).toHaveLength(1);
    expect(check(paired, both, { make, separate: true }).batches).toHaveLength(0);
    check(paired, both, { make: child });
    const named = [...paired.slice(0, 2), ...pack("a", "a.out"), ...pack("b", "b.out")];
    check(named, [], { make });
    check(named, both, { make: child });
  });

  it("checks every demand driving a shared scale and preserves independent makes", () => {
    const make = { ...recipe, id: "make", nodes: [{ ...pool, qty: "1/2 L" }, ...pack("a", "stock")] };
    const exact = { ...use, id: "a" };
    const uncertain = { ...use, id: "b", qty: "1-2 L" };
    const nodes = [fixed, ...pack("a", "stock"), exact, uncertain];
    check(nodes, ["pack-a"], { make });
    check(nodes, ["pack-a", "a/pack-a"], { make, separate: true });
    check([fixed, ...pack("a", "stock"), exact, { ...uncertain, qty: "1 L" }], ["pack-a", "batch:make/pack-a"], {
      make,
    });
  });

  it("applies a selected portion once upstream and limits its consumers even with step surplus", () => {
    const request = { ...use, id: "ready", step: "3 L" };
    const nodes = [request, ...pack("a", { from: "ready", qty: "1/2 L" })];
    check([...nodes, ...pack("b", { from: "ready.out", qty: "1/2 L" })], both, { make: child });
    check([...nodes, ...pack("b", { from: "ready.out", qty: "3/4 L" })], [], { make: child });
  });
});

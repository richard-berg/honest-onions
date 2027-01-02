import { productId, techniqueId } from "./references.ts";
import { Bundle, type ChoiceNode, FORMAT, type Node, type UseOption } from "@honestonions/recipe-schema";
import { describe, expect, it, vi } from "vitest";
import * as expansion from "../src/core/expand.ts";
import { type Resolved, allergens, buildLibrary, expand, graphIssues, interfaceDiff } from "../src/core/index.ts";

const oil = { product: productId("oil"), qty: "10 g" };
const required: Node = { id: "fat", kind: "input", ...oil };

function fat(rich = "oil", defaultFat = "light"): ChoiceNode {
  return {
    id: "fat",
    kind: "choice",
    default: defaultFat,
    options: { light: oil, rich: { product: productId(rich), qty: "10 g" } },
  };
}

function recipe(id: string, product: string, node: Node) {
  return {
    id,
    produces: [{ port: "out", product: productId(product) }],
    params: { batch: { kind: "scale", default: "10 g" } },
    nodes: [node],
    outputs: { out: { from: node.id } },
  };
}

function dish(
  second: Node,
  { first = fat(), fixed = [], defaultSauce = "first" }: { first?: Node; fixed?: string[]; defaultSauce?: string } = {},
): Resolved {
  const use = (implementation: string) => ({
    product: productId("sauce"),
    qty: "10 g",
    measured: "after",
    select: { implementation },
  });
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: productId("dish"), slug: "dish", name: "Dish" },
      { id: productId("sauce"), slug: "sauce", name: "Sauce" },
      { id: productId("oil"), slug: "oil", name: "Oil" },
      { id: productId("olive-oil"), slug: "olive-oil", name: "Olive oil" },
      { id: productId("pecan"), slug: "pecan", name: "Pecan", allergens: ["tree-nut"] },
    ],
    implementations: [
      recipe("first-sauce", "sauce", first),
      recipe("second-sauce", "sauce", second),
      recipe("oil-prep", "oil", required),
      {
        id: "dish",
        produces: [{ port: "out", product: productId("dish") }],
        params: {},
        nodes: [
          {
            id: "sauce",
            kind: "choice",
            default: defaultSauce,
            options: { first: use("first-sauce"), second: use("second-sauce") },
          },
          ...fixed.map((id) => ({ id, kind: "use", ...use("second-sauce"), choose: { fat: "light" } })),
          { id: "mix", kind: "op", technique: techniqueId("mix"), in: ["sauce", ...fixed], text: "Mix." },
        ],
        outputs: { out: { from: "mix" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);
  expect(lib.issues).toEqual([]);
  for (const impl of bundle.implementations) expect(graphIssues(impl)).toEqual([]);
  return { lib, id: "dish" };
}

function resolve({ lib, id }: Resolved, choose: Record<string, string>) {
  const exp = expand(lib, id, { choose });
  expect(exp.issues).toEqual([]);
  return {
    allergens: [...allergens(exp, lib)],
    batches: exp.batches,
    selection: exp.selections.find((s) => s.at === "sauce/fat"),
    product: exp.nodes.find((n) => n.path === "sauce/fat")?.product,
  };
}

const compatible = { compatibility: "compatible", reasons: [] };

describe("interfaceDiff under different sauce choices at the same path", () => {
  it.each([false, true])("finds an allergen only in the second sauce's rich option (shared batch %s)", (shared) => {
    const fixed = shared ? ["left", "right"] : [];
    const before = dish(fat(), { fixed });
    const after = dish(fat("pecan"), { fixed });
    const secondRich = { sauce: "second", "sauce/fat": "rich" };
    const defaults = resolve(after, {});
    const second = resolve(after, { sauce: "second" });
    expect(defaults.allergens).toEqual([]);
    expect(second.allergens).toEqual([]);
    if (shared) {
      expect(defaults.batches).toMatchObject([
        { path: "batch:second-sauce", members: [{ path: "left" }, { path: "right" }] },
      ]);
      expect(second.batches).toMatchObject([
        { path: "batch:second-sauce", members: [{ path: "sauce" }, { path: "left" }, { path: "right" }] },
      ]);
    }
    expect(resolve(after, { "sauce/fat": "rich" }).allergens).toEqual([]);
    expect(resolve(before, secondRich).allergens).toEqual([]);
    expect(resolve(after, secondRich).allergens).toEqual([["tree-nut", [productId("pecan")]]]);

    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "allergens", at: "tree-nut", reason: expect.stringContaining("option") }],
    });
  });

  it.each([false, true])("keeps allergen removal and self-comparisons compatible (shared batch %s)", (shared) => {
    const fixed = shared ? ["left", "right"] : [];
    const before = dish(fat(), { fixed });
    const after = dish(fat("pecan"), { fixed });
    expect(interfaceDiff(after, before)).toEqual(compatible);
    expect(interfaceDiff(before, before)).toEqual(compatible);
    expect(interfaceDiff(after, after)).toEqual(compatible);
  });

  it("compares a new choice with the required fat in the selected sauce", () => {
    const first = required;
    const before = dish(required, { first });
    const changed = dish(fat("olive-oil", "rich"), { first });
    const preserved = dish(fat("olive-oil"), { first });
    const second = { sauce: "second" };
    expect(resolve(before, second).product).toBe(productId("oil"));
    expect(resolve(changed, second).product).toBe(productId("olive-oil"));
    expect(resolve(preserved, second).product).toBe(productId("oil"));
    expect(interfaceDiff(before, preserved)).toEqual(compatible);
    expect(interfaceDiff(before, changed)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("default") }],
    });
  });

  it("compares the Product even when the required fat or the new default expands into a sub-recipe", () => {
    const prepared: UseOption = { ...oil, measured: "after", select: { implementation: "oil-prep" } };
    const made = dish({ id: "fat", kind: "use", ...prepared });
    const preserved = dish({ ...fat(), options: { light: prepared, rich: oil } });
    const changed = dish(fat("olive-oil", "rich"));
    const second = { sauce: "second" };
    for (const side of [made, preserved]) {
      expect(resolve(side, second).selection).toMatchObject({ product: productId("oil"), impl: "oil-prep" });
    }
    expect(resolve(changed, second).product).toBe(productId("olive-oil"));
    expect(interfaceDiff(dish(required), preserved)).toEqual(compatible);
    expect(interfaceDiff(made, changed)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("default") }],
    });
  });

  const extra = { ...fat(), options: { ...fat().options, extra: oil } };

  it("reports removal of a fat option offered only by the second sauce", () => {
    const before = dish(extra);
    const after = dish(fat());
    expect(resolve(before, { sauce: "second", "sauce/fat": "extra" }).product).toBe(productId("oil"));
    expect(interfaceDiff(after, before)).toEqual(compatible);
    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("extra") }],
    });
  });

  it("keeps each sauce's fat options when only the default sauce changes", () => {
    expect(interfaceDiff(dish(extra), dish(extra, { defaultSauce: "second" }))).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce", reason: expect.stringContaining("default") }],
    });
  });

  it("reports a change to only the second sauce's default fat", () => {
    expect(interfaceDiff(dish(fat()), dish(fat("oil", "rich")))).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("default") }],
    });
  });

  it("reports the changed default at the member path when the second sauce stops sharing a batch", () => {
    const fixed = ["left"];
    const before = dish(fat(), { fixed });
    const after = dish(fat("oil", "rich"), { fixed });
    const second = { sauce: "second" };
    expect(resolve(before, second).batches).toMatchObject([
      { path: "batch:second-sauce", members: [{ path: "sauce" }, { path: "left" }] },
    ]);
    expect(resolve(after, second).batches).toEqual([]);
    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("default") }],
    });
  });
});

function aliases(
  rich: string,
  split = false,
  distinct = false,
  count = 6,
  paired = false,
  common = false,
  diverge = false,
): Resolved {
  const implementations = [recipe("leaf", "sauce", fat(rich)), recipe("plain", "sauce", required)];
  function chain(group: string) {
    let child = "leaf";
    for (let level = 0; level < 6; level++) {
      const id = `${group}layer-${level}`;
      const prefix = distinct ? id : `${group}option`;
      const options: Record<string, UseOption> = {};
      for (let i = 0; i < count; i++) {
        options[common && i === 0 ? "common" : diverge && i === 1 ? "shared" : `${prefix}-${i}`] = {
          product: productId("sauce"),
          qty: "10 g",
          measured: "after",
          select: {
            implementation: (split && level === 0 && i === 5) || (diverge && group && i === 1) ? "plain" : child,
          },
        };
      }
      implementations.push(
        recipe(id, "sauce", { id: "next", kind: "choice", default: common ? "common" : `${prefix}-0`, options }),
      );
      child = id;
    }
    return child;
  }
  let child = chain("");
  if (paired) {
    const use = (implementation: string): UseOption => ({
      product: productId("sauce"),
      qty: "10 g",
      measured: "after",
      select: { implementation },
    });
    implementations.push(
      recipe("pair", "sauce", {
        id: "pick",
        kind: "choice",
        default: "left",
        options: { left: use(child), right: use(chain("right-")) },
      }),
    );
    child = "pair";
  }
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: productId("sauce"), slug: "sauce", name: "Sauce" },
      { id: productId("oil"), slug: "oil", name: "Oil" },
      { id: productId("pecan"), slug: "pecan", name: "Pecan", allergens: ["tree-nut"] },
    ],
    implementations,
  });
  const lib = buildLibrary([bundle]);
  expect(lib.issues).toEqual([]);
  return { lib, id: child };
}

function boundedDiff(before: Resolved, after: Resolved, budget = 12) {
  const realExpand = expansion.expand;
  let calls = 0;
  const spy = vi.spyOn(expansion, "expand").mockImplementation((...args) => {
    if (++calls > budget) throw new Error("Expansion budget exceeded");
    return realExpand(...args);
  });
  try {
    return interfaceDiff(before, after);
  } finally {
    spy.mockRestore();
  }
}

it.each([false, true])("bounds nested aliases and finds a leaf allergen (distinct names %s)", (distinct) => {
  expect(boundedDiff(aliases("oil", false, distinct), aliases("pecan", false, distinct)).reasons).toEqual([
    { part: "allergens", at: "tree-nut", reason: expect.stringContaining("option") },
  ]);
});

it("compares a formerly identical option when its pin changes on only one side", () => {
  expect(boundedDiff(aliases("oil"), aliases("oil", true)).reasons).toEqual([
    {
      part: "choice",
      at: "next/next/next/next/next/next/fat",
      reason: expect.stringContaining("no longer a choice"),
    },
  ]);
});

it("bounds additive aliases even when every level gains an option", () => {
  expect(boundedDiff(aliases("oil"), aliases("oil", false, false, 7))).toEqual(compatible);
});

it("reports removed alias names without claiming that their shared descendants disappeared", () => {
  const { reasons } = boundedDiff(aliases("oil", false, false, 7), aliases("oil"));
  expect(reasons).toHaveLength(6);
  for (const finding of reasons) expect(finding.reason).toContain("no longer offers option-6");
});

it("coalesces aliases with disjoint names in alternative branches at the same path", () => {
  const pair = aliases("oil", false, false, 6, true);
  expect(boundedDiff(pair, pair, 20)).toEqual(compatible);
});

it("keeps overlapping alias names local to their enclosing choice", () => {
  const pair = aliases("oil", false, false, 6, true, true);
  expect(boundedDiff(pair, pair, 20)).toEqual(compatible);
});

it("does not report lost descendants when the old default alias disappears", () => {
  const before = aliases("oil", false, false, 7);
  const outer = before.lib.implementations.get(before.id)?.nodes[0];
  if (outer?.kind !== "choice") throw new Error("missing outer choice");
  Object.defineProperty(outer, "default", { value: "option-6" });
  const { reasons } = boundedDiff(before, aliases("oil"));
  expect(reasons).toHaveLength(7);
  for (const finding of reasons) expect(finding.reason).not.toContain("no longer a choice");
});

it("keeps identical pins together even when another branch distinguishes their names", () => {
  const pair = aliases("oil", false, false, 6, true, true, true);
  expect(boundedDiff(pair, pair, 52)).toEqual(compatible);
});

it("matches existing aliases when an earlier name is added in one branch only", () => {
  const before = aliases("oil", false, false, 6, true);
  const after = aliases("oil", false, false, 6, true);
  const left = after.lib.implementations.get("layer-0")?.nodes[0];
  if (left?.kind !== "choice") throw new Error("expected choice");
  Object.defineProperty(left.options, "right-option-1", { value: left.options["option-1"], enumerable: true });
  expect(boundedDiff(before, after, 20)).toEqual(compatible);
});

it("bounds pin labels that reconverge on the same downstream decisions", () => {
  const implementations = [recipe("leaf", "sauce", fat())];
  let left = "leaf";
  let right = left;
  for (let level = 0; level < 8; level++) {
    const use = (implementation: string): UseOption => ({
      product: productId("sauce"),
      qty: "10 g",
      measured: "after",
      select: { implementation },
    });
    const node: ChoiceNode = {
      id: "next",
      kind: "choice",
      default: "first",
      options: { first: use(left), alias: use(left), alternative: use(right) },
    };
    left = `left-${level}`;
    right = `right-${level}`;
    implementations.push(recipe(left, "sauce", node), recipe(right, "sauce", node));
  }
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: productId("sauce"), slug: "sauce", name: "Sauce" },
      { id: productId("oil"), slug: "oil", name: "Oil" },
    ],
    implementations,
  });
  const side = { lib: buildLibrary([bundle]), id: left };
  expect(side.lib.issues).toEqual([]);
  expect(boundedDiff(side, side)).toEqual(compatible);
});

import { Bundle, type ChoiceNode, FORMAT, type Node } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { type Resolved, allergens, buildLibrary, expand, graphIssues, interfaceDiff } from "../src/core/index.ts";

const oil = { product: "oil", qty: "10 g" };
const required: Node = { id: "fat", kind: "input", ...oil };

function fat(rich = "oil", defaultFat = "light"): ChoiceNode {
  return {
    id: "fat",
    kind: "choice",
    default: defaultFat,
    options: { light: oil, rich: { product: rich, qty: "10 g" } },
  };
}

function sauce(id: string, node: Node) {
  return {
    id,
    produces: [{ port: "out", product: "sauce" }],
    params: { batch: { kind: "scale", default: "10 g" } },
    nodes: [node],
    outputs: { out: { from: "fat" } },
  };
}

function dish(
  second: Node,
  {
    first = fat(),
    shared = false,
    defaultSauce = "first",
  }: { first?: Node; shared?: boolean; defaultSauce?: string } = {},
): Resolved {
  const use = (implementation: string) => ({
    product: "sauce",
    qty: "10 g",
    measured: "after",
    select: { implementation },
  });
  const fixed = shared ? ["left", "right"] : [];
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: "dish", name: "Dish" },
      { id: "sauce", name: "Sauce" },
      { id: "oil", name: "Oil" },
      { id: "olive-oil", name: "Olive oil" },
      { id: "pecan", name: "Pecan", allergens: ["tree-nut"] },
    ],
    implementations: [
      sauce("first-sauce", first),
      sauce("second-sauce", second),
      {
        id: "dish",
        produces: [{ port: "out", product: "dish" }],
        params: {},
        nodes: [
          {
            id: "sauce",
            kind: "choice",
            default: defaultSauce,
            options: { first: use("first-sauce"), second: use("second-sauce") },
          },
          ...fixed.map((id) => ({ id, kind: "use", ...use("second-sauce"), choose: { fat: "light" } })),
          { id: "mix", kind: "op", technique: "mix", in: ["sauce", ...fixed], text: "Mix." },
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
    product: exp.nodes.find((n) => n.path === "sauce/fat")?.product,
  };
}

const compatible = { compatibility: "compatible", reasons: [] };

describe("interfaceDiff under different sauce choices at the same path", () => {
  it.each([false, true])("finds an allergen only in the second sauce's rich option (shared batch %s)", (shared) => {
    const before = dish(fat(), { shared });
    const after = dish(fat("pecan"), { shared });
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
    expect(resolve(after, secondRich).allergens).toEqual([["tree-nut", ["pecan"]]]);

    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "allergens", at: "tree-nut", reason: expect.stringContaining("option") }],
    });
  });

  it.each([false, true])("keeps allergen removal and self-comparisons compatible (shared batch %s)", (shared) => {
    const before = dish(fat(), { shared });
    const after = dish(fat("pecan"), { shared });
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
    expect(resolve(before, second).product).toBe("oil");
    expect(resolve(changed, second).product).toBe("olive-oil");
    expect(resolve(preserved, second).product).toBe("oil");
    expect(interfaceDiff(before, preserved)).toEqual(compatible);
    expect(interfaceDiff(before, changed)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("default") }],
    });
  });

  const extra = { ...fat(), options: { ...fat().options, extra: oil } };

  it("reports removal of a fat option offered only by the second sauce", () => {
    const before = dish(extra);
    const after = dish(fat());
    expect(resolve(before, { sauce: "second", "sauce/fat": "extra" }).product).toBe("oil");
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
});

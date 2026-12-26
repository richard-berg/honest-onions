import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { type Resolved, allergens, buildLibrary, expand, graphIssues, interfaceDiff } from "../src/core/index.ts";

interface Sauce {
  rich?: "oil" | "pecan";
  extra?: boolean;
  defaultFat?: "light" | "rich";
}

function sauce(id: string, { rich = "oil", extra = false, defaultFat = "light" }: Sauce) {
  const oil = { product: "oil", qty: "10 g" };
  return {
    id,
    produces: [{ port: "out", product: "sauce" }],
    params: { batch: { kind: "scale", default: "10 g" } },
    nodes: [
      {
        id: "fat",
        kind: "choice",
        default: defaultFat,
        options: { light: oil, rich: { product: rich, qty: "10 g" }, ...(extra ? { extra: oil } : {}) },
      },
    ],
    outputs: { out: { from: "fat" } },
  };
}

function dish(second: Sauce, shared = false, defaultSauce = "first"): Resolved {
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
      { id: "pecan", name: "Pecan", allergens: ["tree-nut"] },
    ],
    implementations: [
      sauce("first-sauce", {}),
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
  return { allergens: [...allergens(exp, lib)], batches: exp.batches };
}

const compatible = { compatibility: "compatible", reasons: [] };

describe("interfaceDiff when both sauces offer a fat choice at sauce/fat", () => {
  it.each([false, true])("finds an allergen only in the second sauce's rich option (shared batch %s)", (shared) => {
    const before = dish({}, shared);
    const after = dish({ rich: "pecan" }, shared);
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
    const before = dish({}, shared);
    const after = dish({ rich: "pecan" }, shared);
    expect(interfaceDiff(after, before)).toEqual(compatible);
    expect(interfaceDiff(before, before)).toEqual(compatible);
    expect(interfaceDiff(after, after)).toEqual(compatible);
  });

  it("reports removal of a fat option offered only by the second sauce", () => {
    const before = dish({ extra: true });
    const after = dish({});
    expect(resolve(before, { sauce: "second", "sauce/fat": "extra" }).allergens).toEqual([]);
    expect(interfaceDiff(after, before)).toEqual(compatible);
    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("extra") }],
    });
  });

  it("keeps each sauce's fat options when only the default sauce changes", () => {
    const before = dish({ extra: true });
    const after = dish({ extra: true }, false, "second");
    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce", reason: expect.stringContaining("default") }],
    });
  });

  it("reports a change to only the second sauce's default fat", () => {
    expect(interfaceDiff(dish({}), dish({ defaultFat: "rich" }))).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "choice", at: "sauce/fat", reason: expect.stringContaining("default") }],
    });
  });
});

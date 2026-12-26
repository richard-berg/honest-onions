import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { type Resolved, allergens, buildLibrary, expand, graphIssues, interfaceDiff } from "../src/core/index.ts";

function dish(secondRich: "oil" | "pecan"): Resolved {
  const sauce = (id: string, rich: string) => ({
    id,
    produces: [{ port: "out", product: "sauce" }],
    params: { batch: { kind: "scale", default: "10 g" } },
    nodes: [
      {
        id: "fat",
        kind: "choice",
        default: "light",
        options: { light: { product: "oil", qty: "10 g" }, rich: { product: rich, qty: "10 g" } },
      },
    ],
    outputs: { out: { from: "fat" } },
  });
  const use = (implementation: string) => ({
    product: "sauce",
    qty: "10 g",
    measured: "after",
    select: { implementation },
  });
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: "dish", name: "Dish" },
      { id: "sauce", name: "Sauce" },
      { id: "oil", name: "Oil" },
      { id: "pecan", name: "Pecan", allergens: ["tree-nut"] },
    ],
    implementations: [
      sauce("first-sauce", "oil"),
      sauce("second-sauce", secondRich),
      {
        id: "dish",
        produces: [{ port: "out", product: "dish" }],
        params: {},
        nodes: [
          {
            id: "sauce",
            kind: "choice",
            default: "first",
            options: { first: use("first-sauce"), second: use("second-sauce") },
          },
        ],
        outputs: { out: { from: "sauce" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);
  expect(lib.issues).toEqual([]);
  for (const impl of bundle.implementations) expect(graphIssues(impl)).toEqual([]);
  return { lib, id: "dish" };
}

function dishAllergens({ lib, id }: Resolved, choose: Record<string, string>) {
  const exp = expand(lib, id, { choose });
  expect(exp.issues).toEqual([]);
  return [...allergens(exp, lib)];
}

describe("interfaceDiff across sauce choices with the same nested fat choice", () => {
  it("reports a new allergen found only in the second sauce's rich option", () => {
    const before = dish("oil");
    const after = dish("pecan");
    const secondRich = { sauce: "second", "sauce/fat": "rich" };
    expect(dishAllergens(before, secondRich)).toEqual([]);
    expect(dishAllergens(after, {})).toEqual([]);
    expect(dishAllergens(after, { sauce: "second" })).toEqual([]);
    expect(dishAllergens(after, { "sauce/fat": "rich" })).toEqual([]);
    expect(dishAllergens(after, secondRich)).toEqual([["tree-nut", ["pecan"]]]);

    expect(interfaceDiff(before, after)).toEqual({
      compatibility: "breaking",
      reasons: [{ part: "allergens", at: "tree-nut", reason: expect.stringContaining("option") }],
    });
  });

  it("keeps removing the allergen and comparing either dish to itself compatible", () => {
    const before = dish("oil");
    const after = dish("pecan");
    const compatible = { compatibility: "compatible", reasons: [] };
    expect(interfaceDiff(after, before)).toEqual(compatible);
    expect(interfaceDiff(before, before)).toEqual(compatible);
    expect(interfaceDiff(after, after)).toEqual(compatible);
  });
});

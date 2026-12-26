import { describe, expect, it } from "vitest";
import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { renderExpansion } from "../src/render/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const lib = buildLibrary([
  Bundle.parse({
    format: FORMAT,
    products: [
      { id: "stock", name: "stock" },
      { id: "oil", name: "oil" },
      { id: "salt-table", name: "table salt", conversions: [{ qty: "1 {pinch}", equals: "1/16 [tsp_us]" }] },
      { id: "soup", name: "soup", conversions: [{ qty: "1 {serving}", equals: "1 [cup_us]" }] },
    ],
    implementations: [
      {
        id: "soup",
        produces: [{ port: "out", product: "soup" }],
        params: { servings: { kind: "scale", default: "2 {serving}" } },
        nodes: [
          { id: "oil", kind: "input", product: "oil", qty: "1 [tsp_us]" },
          { id: "stock", kind: "input", product: "stock", qty: "2 [cup_us]" },
          { id: "salt", kind: "input", product: "salt-table", qty: "2 {pinch}" },
          {
            id: "heat",
            kind: "op",
            technique: "heat",
            text: "Heat {stock}. Stir in {oil}.",
            in: [
              { from: "stock", qty: "1 [cup_us]" },
              { from: "oil", as_needed: true },
            ],
          },
          {
            id: "thin",
            kind: "op",
            technique: "stir",
            text: "Stir in {stock}. Season with {salt}.",
            in: [
              "heat",
              { from: "stock", qty: "1/2 [cup_us]", as_needed: true },
              { from: "salt", qty: "1/2 {pinch}", as_needed: true },
            ],
          },
          {
            id: "finish",
            kind: "op",
            technique: "stir",
            text: "Add {stock}.",
            in: ["thin", { from: "stock", qty: "remainder", as_needed: true }],
          },
        ],
        outputs: { out: { from: "finish" } },
      },
    ],
  }),
]);

describe("as-needed draws in expanded instructions", () => {
  it("uses the full input as the limit when the draw gives no quantity", () => {
    const exp = expand(lib, "soup");
    const text = renderExpansion(exp, lib);
    expect(text).toContain("Stir in up to 1 tsp oil.");
    expect(text).toContain("← 2 cups stock (1 cup), up to 1 tsp oil");
    expect(shoppingList(exp, lib).lines.find((line) => line.product === "oil")?.totals).toEqual(["1 tsp"]);
  });

  it.each([
    { servings: "2 {serving}", fixed: "1 cup", limit: "½ cup", total: "2 cups" },
    { servings: "4 {serving}", fixed: "2 cups", limit: "1 cup", total: "4 cups" },
  ])("limits only as-needed draws and shops for all the stock at $servings", ({ servings, fixed, limit, total }) => {
    const exp = expand(lib, "soup", { params: { servings } });
    expect(lib.issues).toEqual([]);
    expect(exp.issues).toEqual([]);
    const text = renderExpansion(exp, lib);
    expect(text).toContain(`Heat ${fixed} of the stock.`);
    expect(text).toContain(`Stir in up to ${limit} of the stock.`);
    expect(text).toContain("Add up to the rest of the stock.");
    expect(shoppingList(exp, lib).lines.find((line) => line.product === "stock")?.totals).toEqual([total]);
  });

  it.each([
    { servings: "2 {serving}", limit: "1 pinch" },
    { servings: "16 {serving}", limit: "about ¼ tsp" },
  ])("uses the source Product's pinch conversion for the limit at $servings", ({ servings, limit }) => {
    const text = renderExpansion(expand(lib, "soup", { params: { servings } }), lib);
    expect(text).toContain(`Season with up to ${limit} of the table salt.`);
    expect(text).toContain(`salt (${limit}, as needed)`);
  });
});

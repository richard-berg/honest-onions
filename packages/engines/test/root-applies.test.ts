import { productId, techniqueId } from "./references.ts";
import { Bundle, parseQuantity } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, expand } from "../src/core/index.ts";

function dough(params: Record<string, string>, step?: string) {
  const bundle = Bundle.parse({
    format: "recipe-graph/2.0",
    products: [
      { id: productId("flour"), slug: "flour", name: "flour" },
      { id: productId("water"), slug: "water", name: "water" },
      { id: productId("dough"), slug: "dough", name: "dough" },
    ],
    implementations: [
      {
        id: "dough",
        produces: [{ port: "out", product: productId("dough") }],
        params: {
          flour: { kind: "quantity", default: "200 g", step },
          portions: { kind: "scale", default: "4 {portion}" },
        },
        applies: { flour: { min: "100 g", max: "250 g" } },
        nodes: [
          { id: "flour", kind: "input", product: productId("flour"), qty: "$flour" },
          { id: "water", kind: "input", product: productId("water"), qty: "120 g" },
          { id: "mix", kind: "op", technique: techniqueId("mix"), text: "Mix.", in: ["flour", "water"] },
        ],
        outputs: { out: { from: "mix" } },
      },
    ],
  });
  return expand(buildLibrary([bundle]), "dough", { params });
}

describe("the root recipe's applies bounds", () => {
  it.each([
    ["50 g", "30 g", "below its min 100 g"],
    ["300 g", "180 g", "above its max 250 g"],
  ])("reports %s outside the range and keeps the recipe and scaled ingredients", (flour, water, reason) => {
    const exp = dough({ flour });
    expect(exp.root).toBe("dough");
    expect(exp.nodes.find((n) => n.path === "flour")?.qty).toEqual(parseQuantity(flour));
    expect(exp.nodes.find((n) => n.path === "water")?.qty).toEqual(parseQuantity(water));
    expect(exp.issues).toEqual([`param flour=${flour} is ${reason}`]);
  });

  it.each(["100 g", "250 g"])("accepts the exact bound of %s", (flour) => {
    expect(dough({ flour }).issues).toEqual([]);
  });

  it("accepts a request below the minimum when a whole step makes the minimum", () => {
    const exp = dough({ flour: "50 g" }, "100 g");
    expect(exp.rounded?.made).toEqual(parseQuantity("100 g"));
    expect(exp.issues).toEqual([]);
  });

  it("reports an in-range request that rounds above the maximum and keeps the whole batch", () => {
    const exp = dough({ flour: "225 g" }, "100 g");
    expect(exp.rounded).toEqual({ param: "flour", asked: parseQuantity("225 g"), made: parseQuantity("300 g") });
    expect(exp.nodes.find((n) => n.path === "water")?.qty).toEqual(parseQuantity("180 g"));
    expect(exp.issues).toEqual(["param flour=225 g (makes 300 g) is above its max 250 g"]);
  });

  it("checks the flour scaled by a different root param", () => {
    expect(dough({ portions: "6 {portion}" }).issues).toEqual(["param flour=300 g is above its max 250 g"]);
  });
});

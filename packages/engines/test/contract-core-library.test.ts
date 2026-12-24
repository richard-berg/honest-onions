import { Bundle, FORMAT, type Product } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary } from "../src/core/index.ts";

const soup = { id: "soup", name: "Soup" };
const conversions = [{ qty: "1 {serving}", equals: "250 g" }];
const missingFact = "product soup: counted in {serving} but has no serving fact";

function soupIssues(quantities: string[], products: Product[] = [soup]) {
  const inputs = quantities.map((qty, i) => ({ id: `soup-${i}`, kind: "input", product: "soup", qty }));
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [...products, { id: "meal", name: "Meal" }],
    implementations: [
      {
        id: "make-meal",
        produces: [{ port: "out", product: "meal" }],
        params: {},
        nodes: [
          ...inputs,
          { id: "heat", kind: "op", technique: "heat", text: "Heat the soup.", in: inputs.map((n) => n.id) },
        ],
        outputs: { out: { from: "heat" } },
      },
    ],
  });
  return buildLibrary([bundle]).issues;
}

describe("serving facts for ordinary inputs", () => {
  it("requires a serving fact for an input counted in servings even without recipe params", () => {
    expect(soupIssues(["2 {serving}"])).toEqual([missingFact]);
  });

  it("reports a missing serving fact only once for two inputs of the same Product", () => {
    expect(soupIssues(["2 {serving}", "1 {serving}"])).toEqual([missingFact]);
  });

  it("accepts the input Product's own serving fact", () => {
    expect(soupIssues(["2 {serving}"], [{ ...soup, conversions }])).toEqual([]);
  });

  it("accepts a serving fact inherited from a parent Product", () => {
    const parent = { id: "broth", name: "Broth", conversions };
    expect(soupIssues(["2 {serving}"], [{ ...soup, is_a: [parent.id] }, parent])).toEqual([]);
  });

  it("allows an input measured only by mass without a serving fact", () => {
    expect(soupIssues(["500 g"])).toEqual([]);
  });
});

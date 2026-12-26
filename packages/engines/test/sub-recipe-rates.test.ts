import { Bundle, FORMAT, parseQuantity } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, expand } from "../src/core/index.ts";

function expandMeal(qty: string, steps: { child?: string; use?: string } = {}) {
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: "salt", name: "Salt" },
      { id: "soup", name: "Soup", conversions: [{ qty: "1 {serving}", equals: "100 g" }] },
      { id: "meal", name: "Meal" },
    ],
    implementations: [
      {
        id: "season-soup",
        produces: [{ port: "out", product: "soup" }],
        params: { servings: { kind: "scale", default: "4 {serving}", step: steps.child } },
        nodes: [
          { id: "base", kind: "input", product: "soup", qty: "$servings" },
          { id: "salt", kind: "input", product: "salt", qty: "3 g per {serving}" },
          { id: "mix", kind: "op", technique: "mix", text: "Season.", in: ["base", "salt"] },
        ],
        outputs: { out: { from: "mix" } },
      },
      {
        id: "meal",
        produces: [{ port: "out", product: "meal" }],
        params: {},
        nodes: [
          {
            id: "soup",
            kind: "use",
            product: "soup",
            qty,
            step: steps.use,
            measured: "after",
            select: { implementation: "season-soup" },
          },
        ],
        outputs: { out: { from: "soup" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);
  expect(lib.issues).toEqual([]);
  const exp = expand(lib, "meal");
  expect(exp.issues).toEqual([]);
  expect(exp.selections[0]?.demand).toEqual(parseQuantity(qty));
  const amount = (path: string) => exp.nodes.find((n) => n.path === path)?.qty;
  return { base: amount("soup/base"), salt: amount("soup/salt"), selection: exp.selections[0] };
}

describe("rates in a sub-recipe", () => {
  it("uses the Product's serving fact for the rate and keeps the parent's demand in grams", () => {
    const { base, salt, selection } = expandMeal("200 g");
    expect(base).toEqual(parseQuantity("200 g"));
    expect(salt).toEqual(parseQuantity("~6 g"));
    expect(selection?.made).toBeUndefined();
    expect(selection?.surplus).toBeUndefined();
  });

  it("keeps the rate exact when the parent asks in servings", () => {
    expect(expandMeal("2 {serving}").salt).toEqual(parseQuantity("6 g"));
  });

  it("uses the whole servings the child makes and reports the surplus in grams", () => {
    const { base, salt, selection } = expandMeal("250 g", { child: "1 {serving}" });
    expect(base).toEqual(parseQuantity("3 {serving}"));
    expect(salt).toEqual(parseQuantity("9 g"));
    expect(selection?.made).toEqual(parseQuantity("3 {serving}"));
    expect(selection?.surplus).toEqual(parseQuantity("~50 g"));
  });

  it("converts the amount rounded up by the parent's step before applying the rate", () => {
    const { salt, selection } = expandMeal("150 g", { use: "100 g" });
    expect(salt).toEqual(parseQuantity("~6 g"));
    expect(selection?.made).toEqual(parseQuantity("~2 {serving}"));
    expect(selection?.surplus).toEqual(parseQuantity("50 g"));
  });
});

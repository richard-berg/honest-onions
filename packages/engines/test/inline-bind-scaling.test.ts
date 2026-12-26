import { describe, expect, it } from "vitest";
import { FORMAT, Implementation, parseQuantity } from "@honestonions/recipe-schema";
import { buildLibrary, expand, inlineSubRecipe } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const recipe = (id: string, nodes: unknown[], from: string, batch = "1 {recipe}") =>
  Implementation.parse({
    id,
    produces: [{ port: "out", product: id }],
    params: { batch: { kind: "scale", default: batch } },
    nodes,
    outputs: { out: { from } },
  });
const use = (id: string, qty: string) => ({
  id,
  kind: "use",
  product: id,
  qty,
  measured: "after",
  select: { implementation: id },
});
const open = (id: string, product: string) => ({ id, kind: "input", product, open: true });

const dressing = recipe(
  "dressing",
  [
    open("sweetener", "honey"),
    open("acid", "vinegar"),
    open("base", "oil"),
    open("finish", "oil"),
    { id: "mix", kind: "op", technique: "mix", text: "Mix.", in: ["sweetener", "acid", "base", "finish"] },
  ],
  "mix",
  "75 g",
);
const salad = recipe(
  "salad",
  [
    { id: "vinegar", kind: "input", product: "vinegar", qty: "20 g" },
    { id: "oil", kind: "input", product: "oil", qty: "80 g" },
    {
      ...use("dressing", "150 g"),
      bind: {
        sweetener: { product: "honey", qty: "50 g" },
        acid: { from: "vinegar", qty: "20 g" },
        base: { from: "oil", qty: "50 %" },
        finish: { from: "oil", qty: "remainder" },
      },
    },
  ],
  "dressing",
);
const meal = recipe("meal", [use("salad", "2 {recipe}")], "salad");
const library = (parent: Implementation) =>
  buildLibrary([{ format: FORMAT, implementations: [dressing, salad, parent] }]);
const original = library(meal);
const inlined = library(inlineSubRecipe(meal, "salad", original));

describe.each([
  { stage: "before", lib: original, prefix: "salad/" },
  { stage: "after", lib: inlined, prefix: "" },
])("a double batch $stage inlining", ({ lib, prefix }) => {
  const exp = expand(lib, "meal");
  const input = (id: string) => exp.nodes.find((n) => n.path === `${prefix}dressing/${id}`);

  it("doubles both the dressing demand and the honey bound to its open input", () => {
    expect(lib.issues).toEqual([]);
    expect(exp.issues).toEqual([]);
    const dressingUse = exp.selections.find((s) => s.at === `${prefix}dressing`);
    expect(dressingUse?.demand).toEqual(parseQuantity("300 g"));
    expect(input("sweetener")?.qty).toEqual(parseQuantity("100 g"));
  });

  it("shops for the doubled amount and counts each source only once", () => {
    expect(shoppingList(exp, lib).lines).toMatchObject([
      { product: "honey", totals: ["100 g"] },
      { product: "oil", totals: ["160 g"] },
      { product: "vinegar", totals: ["40 g"] },
    ]);
  });

  it("doubles a measured draw but keeps a percentage share and the remainder", () => {
    expect(input("acid")?.inputs).toEqual([{ from: `${prefix}vinegar`, qty: parseQuantity("40 g") }]);
    expect(input("base")?.inputs).toEqual([{ from: `${prefix}oil`, qty: parseQuantity("50 %") }]);
    expect(input("finish")?.inputs).toEqual([{ from: `${prefix}oil`, qty: "remainder" }]);
  });
});

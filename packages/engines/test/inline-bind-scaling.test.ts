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
    open("extra", "oil"),
    open("finish", "oil"),
    { id: "mix", kind: "op", technique: "mix", text: "Mix.", in: ["sweetener", "acid", "base", "extra", "finish"] },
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
        extra: { from: "oil", qty: "5 g + 10 %" },
        finish: { from: "oil", qty: "remainder" },
      },
    },
  ],
  "dressing",
);
const library = (parent: Implementation, child = salad) =>
  buildLibrary([{ format: FORMAT, implementations: [dressing, child, parent] }]);

const doubled = { dressing: "300 g", honey: "100 g", vinegar: "40 g", oil: "160 g" };
const single = { dressing: "150 g", honey: "50 g", vinegar: "20 g", oil: "80 g" };

describe.each([
  { demand: "2 {recipe}", amounts: doubled, extra: "10 g + 20 %", mark: "", about: "" },
  { demand: "~2 {recipe}", amounts: doubled, extra: "~10 g + ~20 %", mark: "~", about: "about " },
  { demand: "~1 {recipe}", amounts: single, extra: "~5 g + ~10 %", mark: "~", about: "about " },
])("a meal asking for $demand of salad", ({ demand, amounts, extra, mark, about }) => {
  const { dressing: dressingQty, honey, vinegar, oil } = amounts;
  const meal = recipe("meal", [use("salad", demand)], "salad");
  const original = library(meal);
  const inlined = library(Implementation.parse(inlineSubRecipe(meal, "salad", original)));

  describe.each([
    { stage: "before", lib: original, prefix: "salad/" },
    { stage: "after", lib: inlined, prefix: "" },
  ])("$stage inlining", ({ lib, prefix }) => {
    const exp = expand(lib, "meal");
    const input = (id: string) => exp.nodes.find((n) => n.path === `${prefix}dressing/${id}`);

    it("scales the honey with the salad, independently of the dressing's batch size", () => {
      expect(lib.issues).toEqual([]);
      expect(exp.issues).toEqual([]);
      expect(input("sweetener")?.qty).toEqual(parseQuantity(mark + honey));
      expect(exp.selections.find((s) => s.at === `${prefix}dressing`)?.demand).toEqual(
        parseQuantity(mark + dressingQty),
      );
    });

    it("scales a measured draw from another ingredient", () => {
      expect(input("acid")?.inputs).toEqual([{ from: `${prefix}vinegar`, qty: parseQuantity(mark + vinegar) }]);
    });

    it("scales every term of a mixed draw but keeps a percentage share and the remainder", () => {
      expect(input("extra")?.inputs).toEqual([{ from: `${prefix}oil`, qty: parseQuantity(extra) }]);
      expect(input("base")?.inputs).toEqual([{ from: `${prefix}oil`, qty: parseQuantity("50 %") }]);
      expect(input("finish")?.inputs).toEqual([{ from: `${prefix}oil`, qty: "remainder" }]);
    });

    it("shops once for each source and keeps approximate amounts in the parts", () => {
      expect(shoppingList(exp, lib).lines).toMatchObject([
        { product: "honey", totals: [honey], parts: [{ path: `${prefix}dressing/sweetener`, qty: about + honey }] },
        { product: "oil", totals: [oil], parts: [{ path: `${prefix}oil`, qty: about + oil }] },
        { product: "vinegar", totals: [vinegar], parts: [{ path: `${prefix}vinegar`, qty: about + vinegar }] },
      ]);
    });
  });
});

it("treats an all-percentage draw as a share and a direct Product percentage as an amount", () => {
  const child = recipe(
    "salad",
    [
      { id: "oil", kind: "input", product: "oil", qty: "80 g" },
      {
        ...use("dressing", "150 g"),
        bind: {
          sweetener: { product: "honey", qty: "20 %" },
          base: { from: "oil", qty: "10 % + 10 %" },
        },
      },
    ],
    "dressing",
  );
  const meal = recipe("meal", [use("salad", "2 {recipe}")], "salad");
  const original = library(meal, child);
  const inlined = library(inlineSubRecipe(meal, "salad", original), child);
  for (const lib of [original, inlined]) {
    const exp = expand(lib, "meal");
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.node.id === "sweetener")?.qty).toEqual(parseQuantity("40 %"));
    expect(exp.nodes.find((n) => n.node.id === "base")?.inputs).toMatchObject([{ qty: parseQuantity("10 % + 10 %") }]);
  }
});

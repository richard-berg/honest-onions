import { FORMAT, Implementation, parseQuantity } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, expand } from "../src/core/index.ts";
import { renderExpansion, renderImplementation, renderShopping } from "../src/render/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const recipe = Implementation.parse({
  id: "lemon-salt",
  produces: [{ port: "out", product: "lemon-salt" }],
  params: { batch: { kind: "scale", default: "1 {batch}" } },
  nodes: [
    {
      id: "lemon",
      kind: "input",
      product: "lemon",
      qty: "~1 {lemon}",
      measured: "before",
      prep: "zest",
      equivalent: { qty: "2 [tsp_us]", measured: "after" },
    },
    {
      id: "salt",
      kind: "input",
      product: "salt",
      qty: "3 g",
      scaling: "fixed",
      equivalent: { qty: "~1/2 [tsp_us]" },
    },
    { id: "mix", kind: "op", technique: "mix", in: ["lemon", "salt"], text: "Mix {lemon} with the salt." },
  ],
  outputs: { out: { from: "mix" } },
});
const lib = buildLibrary([
  {
    format: FORMAT,
    products: [{ id: "lemon", name: "lemon", round_to: "1 {lemon}" }],
    implementations: [recipe],
  },
]);
const batches = (batch: string) => expand(lib, recipe.id, { params: { batch } });

describe("source equivalents", () => {
  it("scales both measures together and leaves fixed quantities and the authored recipe alone", () => {
    const two = batches("2 {batch}");
    expect(two.issues).toEqual([]);
    expect(two.nodes.find((n) => n.path === "lemon")).toMatchObject({
      qty: parseQuantity("~2 {lemon}"),
      equivalent: { qty: parseQuantity("4 [tsp_us]"), measured: "after" },
    });
    expect(two.nodes.find((n) => n.path === "salt")).toMatchObject({
      qty: parseQuantity("3 g"),
      equivalent: { qty: parseQuantity("~1/2 [tsp_us]") },
    });
    expect(recipe.nodes[0]).toMatchObject({ qty: "~1 {lemon}", equivalent: { qty: "2 [tsp_us]" } });
  });

  it("uses the scale before rounding the purchase count", () => {
    const half = batches("1/2 {batch}");
    expect(half.nodes.find((n) => n.path === "lemon")).toMatchObject({
      exact: parseQuantity("~1/2 {lemon}"),
      qty: parseQuantity("1 {lemon}"),
      equivalent: { qty: parseQuantity("1 [tsp_us]") },
    });
    expect(renderExpansion(half, lib)).toContain("1 lemon (1 tsp zest)");
  });

  it("follows each input's own parameter when the cook sets two different scales", () => {
    const dough = Implementation.parse({
      id: "dough",
      produces: [{ port: "out", product: "dough" }],
      params: { a: { kind: "quantity", default: "100 g" }, b: { kind: "quantity", default: "10 g" } },
      nodes: [
        { id: "flour", kind: "input", product: "flour", qty: "$a", equivalent: { qty: "1 [cup_us]" } },
        { id: "salt", kind: "input", product: "salt", qty: "$b", equivalent: { qty: "2 [tsp_us]" } },
        { id: "mix", kind: "op", technique: "mix", in: ["flour", "salt"], text: "Mix {flour} with {salt}." },
      ],
      outputs: { out: { from: "mix" } },
    });
    const library = buildLibrary([{ format: FORMAT, implementations: [dough] }]);
    const exp = expand(library, dough.id, { params: { a: "200 g", b: "30 g" } });
    expect(exp.issues).toEqual([]);
    expect(exp.nodes).toMatchObject([
      { path: "flour", qty: parseQuantity("200 g"), equivalent: { qty: parseQuantity("2 [cup_us]") } },
      { path: "salt", qty: parseQuantity("30 g"), equivalent: { qty: parseQuantity("6 [tsp_us]") } },
      { path: "mix" },
    ]);
    expect(renderExpansion(exp, library)).toContain("Mix 200 g flour (2 cups) with 30 g salt (6 tsp).");
  });

  it("scales a rate's equivalent by the change in its own parameter", () => {
    const menu = Implementation.parse({
      id: "menu",
      produces: [{ port: "out", product: "juice" }],
      params: { guests: { kind: "scale", default: "2 {guest}" }, batch: { kind: "scale", default: "1 {batch}" } },
      nodes: [
        {
          id: "juice",
          kind: "input",
          product: "juice",
          qty: "1 [cup_us] per {guest}",
          equivalent: { qty: "4 {orange}", measured: "before" },
        },
        { id: "pour", kind: "op", technique: "pour", in: ["juice"], text: "Pour {juice}." },
      ],
      outputs: { out: { from: "pour" } },
    });
    const library = buildLibrary([{ format: FORMAT, implementations: [menu] }]);
    const exp = expand(library, menu.id, { params: { guests: "4 {guest}", batch: "3 {batch}" } });
    expect(exp.issues).toEqual([]);
    expect(renderExpansion(exp, library)).toContain("Pour 4 cups juice (8 oranges before prep).");
  });

  it("keeps the unit only once in a compound input path that is also the Product id", () => {
    const sage = Implementation.parse({
      id: "sage",
      produces: [{ port: "out", product: "sage" }],
      params: {},
      nodes: [
        { id: "sage_sprigs", kind: "input", product: "sage_sprigs", qty: "2 {sprig}", equivalent: { qty: "1 g" } },
        { id: "chop", kind: "op", technique: "chop", in: ["sage_sprigs"], text: "Chop." },
      ],
      outputs: { out: { from: "chop" } },
    });
    const library = buildLibrary([{ format: FORMAT, implementations: [sage] }]);
    expect(renderExpansion(expand(library, sage.id), library)).toContain("← 2 sage_sprigs (1 g)");
  });

  it("shows the equivalent on the card, in step text and on input lines without placeholders", () => {
    const card = renderImplementation(recipe, lib);
    expect(card).toContain("- about 1 lemon (2 tsp zest)");
    expect(card).toContain("- 3 g salt (about ½ tsp)");
    expect(renderExpansion(expand(lib, recipe.id), lib)).toContain("Mix about 1 lemon (2 tsp zest) with the salt.");
    const expanded = renderExpansion(batches("2 {batch}"), lib);
    expect(expanded).toContain("Mix about 2 lemons (4 tsp zest) with the salt.");
    expect(expanded).toContain("← about 2 lemons (4 tsp zest), 3 g salt (about ½ tsp)");
  });

  it("shops only for primary amounts, in totals and individual contributions", () => {
    const list = shoppingList(batches("2 {batch}"), lib);
    expect(list.lines).toEqual([
      { product: "lemon", totals: ["2 lemons"], parts: [{ path: "lemon", qty: "about 2 lemons" }], unquantified: [] },
      { product: "salt", totals: ["3 g"], parts: [{ path: "salt", qty: "3 g" }], unquantified: [] },
    ]);
    expect(renderShopping(list, lib)).not.toContain("tsp");
  });

  it("shows both measures when the only step is omitted and the input becomes the output", () => {
    const sugar = Implementation.parse({
      id: "sifted-sugar",
      produces: [{ port: "out", product: "sugar" }],
      params: recipe.params,
      nodes: [
        { id: "sugar", kind: "input", product: "sugar", qty: "12 g", equivalent: { qty: "1 [tbs_us]" } },
        { id: "sift", kind: "op", technique: "sift", in: ["sugar"], text: "Sift.", optional: true },
      ],
      outputs: { out: { from: "sift" } },
    });
    const library = buildLibrary([{ format: FORMAT, implementations: [sugar] }]);
    const params = { batch: "2 {batch}" };
    const omitted = expand(library, sugar.id, { params });
    expect(omitted.outputs).toEqual({ out: "sugar" });
    expect(shoppingList(omitted, library).lines).toMatchObject([{ product: "sugar", totals: ["24 g"] }]);
    expect(renderExpansion(omitted, library)).toContain("24 g sugar (2 tbsp)");
    const included = expand(library, sugar.id, { params, includeOptional: true });
    expect(renderExpansion(included, library).match(/24 g sugar \(2 tbsp\)/g)).toHaveLength(1);
  });

  it("reads equivalent pinches as teaspoons only when the Product has a pinch fact", () => {
    const seasoning = Implementation.parse({
      id: "seasoning",
      produces: [{ port: "out", product: "seasoning" }],
      params: recipe.params,
      nodes: [
        { id: "salt", kind: "input", product: "salt", qty: "1 g", equivalent: { qty: "2 {pinch}" } },
        { id: "pepper", kind: "input", product: "pepper", qty: "1 g", equivalent: { qty: "2 {pinch}" } },
        { id: "mix", kind: "op", technique: "mix", in: ["salt", "pepper"], text: "Mix {salt} and {pepper}." },
      ],
      outputs: { out: { from: "mix" } },
    });
    const library = buildLibrary([
      {
        format: FORMAT,
        products: [
          { id: "salt", name: "salt", conversions: [{ qty: "1 {pinch}", equals: "1/16 [tsp_us]" }] },
          { id: "pepper", name: "pepper" },
        ],
        implementations: [seasoning],
      },
    ]);
    expect(renderImplementation(seasoning, library)).toContain("1 g salt (2 pinches)");
    const two = expand(library, seasoning.id, { params: { batch: "2 {batch}" } });
    expect(renderExpansion(two, library)).toContain("Mix 2 g salt (about ¼ tsp) and 2 g pepper (4 pinches).");
    expect(two.nodes.find((n) => n.path === "salt")).toMatchObject({ equivalent: { qty: parseQuantity("4 {pinch}") } });
  });
});

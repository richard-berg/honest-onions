// Target: packages/engines/test/inline-bind.test.ts
import { productId, techniqueId } from "./references.ts";
import { Implementation } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, graphIssues, inlineSubRecipe } from "../src/core/index.ts";

// #262: inlining a use rewrites every `bind.from` that named it, or a node it renamed.

const recipe = (id: string, nodes: unknown[], from: string, product: string = id) =>
  Implementation.parse({
    id,
    produces: [{ port: "out", product: productId(product) }],
    params: { batch: { kind: "scale", default: "1 {recipe}" } },
    nodes,
    outputs: { out: { from } },
  });
const op = (id: string, ...inputs: string[]) => ({
  id,
  kind: "op",
  technique: techniqueId("mix"),
  in: inputs,
  text: "Mix.",
});
const input = (id: string) => ({ id, kind: "input", product: productId(id), qty: "10 g" });
const use = (id: string, implementation: string, bind?: Record<string, { from: string }>) => ({
  id,
  kind: "use",
  product: productId(implementation),
  qty: "1 {recipe}",
  measured: "after",
  select: { implementation },
  ...(bind ? { bind } : {}),
});

const sauce = recipe("sauce", [input("butter"), op("melt", "butter")], "melt");
const pie = recipe("pie", [input("fat"), op("bake", "fat")], "bake");
/** A child whose own `use` binds from one of its nodes. */
const gravied = recipe("gravied", [op("stock"), use("crust", "pie", { fat: { from: "stock" } })], "crust");
const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [sauce, pie, gravied] }]);
const node = (i: Implementation, id: string) => i.nodes.find((n) => n.id === id);

describe("inlining a use that another node binds from", () => {
  it("rewrites a use's bind to the child's result node", () => {
    const parent = recipe("dish", [use("gravy", "sauce"), use("top", "pie", { fat: { from: "gravy" } })], "top");
    expect(graphIssues(parent)).toEqual([]);
    const result = inlineSubRecipe(parent, "gravy", lib);
    expect(node(result, "top")).toMatchObject({ bind: { fat: { from: "melt" } } });
    expect(graphIssues(result)).toEqual([]);
  });

  it("rewrites a choice option's bind too", () => {
    const choice = {
      id: "top",
      kind: "choice",
      options: {
        baked: {
          product: productId("pie"),
          qty: "1 {recipe}",
          measured: "after",
          select: { implementation: "pie" },
          bind: { fat: { from: "gravy" } },
        },
        bought: { product: productId("pie"), qty: "1 {recipe}", measured: "after", select: { buy: {} } },
      },
      default: "baked",
    };
    const parent = recipe("dish", [use("gravy", "sauce"), choice], "top");
    expect(graphIssues(parent)).toEqual([]);
    const result = inlineSubRecipe(parent, "gravy", lib);
    expect(node(result, "top")).toMatchObject({ options: { baked: { bind: { fat: { from: "melt" } } } } });
    expect(graphIssues(result)).toEqual([]);
  });

  it("follows a child's bind to a node renamed on collision", () => {
    const parent = recipe("dish", [op("stock"), use("mid", "gravied"), op("serve", "stock", "mid")], "serve");
    expect(graphIssues(parent)).toEqual([]);
    const result = inlineSubRecipe(parent, "mid", lib);
    expect(node(result, "crust")).toMatchObject({ bind: { fat: { from: "mid_stock" } } });
    expect(graphIssues(result)).toEqual([]);
  });
});

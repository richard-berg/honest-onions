// Target: packages/engines/test/bind-cycle.test.ts
import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { dependencies, extractSubRecipe, graphIssues } from "../src/core/index.ts";

// A `bind`'s `from` is a data edge of the recipe graph, on a use and on a choice option.

const op = (id: string, ...inputs: string[]) => ({
  id,
  kind: "op",
  technique: techniqueId("mix"),
  in: inputs,
  text: id,
});
const input = (id: string) => ({ id, kind: "input", product: productId(id), qty: "100 g" });
const use = (from: string) => ({
  id: "u",
  kind: "use",
  product: productId("sauce"),
  qty: "100 g",
  measured: "after",
  select: { implementation: "sauce" },
  bind: { base: { from } },
});
const choice = (from: string) => ({
  id: "u",
  kind: "choice",
  default: "made",
  options: {
    made: {
      product: productId("sauce"),
      qty: "100 g",
      measured: "after",
      select: { implementation: "sauce" },
      bind: { base: { from } },
    },
  },
});
const recipe = (nodes: unknown[], from: string) =>
  Implementation.parse({
    id: "dish",
    produces: [{ port: "out", product: productId("dish") }],
    params: {},
    nodes,
    outputs: { out: { from } },
  });

describe.each([
  ["a use", use],
  ["a choice option", choice],
])("a bind on %s", (_name, bound) => {
  it("is a cycle when its source needs what it feeds", () => {
    const impl = recipe([bound("finish"), op("finish", "u")], "finish");
    expect(graphIssues(impl)).toEqual(["dish: cycle among u, finish"]);
  });

  it("is fine when its source comes first", () => {
    const impl = recipe([input("tomato"), op("prep", "tomato"), bound("prep"), op("finish", "u")], "finish");
    expect(graphIssues(impl)).toEqual([]);
  });

  it("moves its source into an extracted sub-recipe", () => {
    const impl = recipe([input("tomato"), op("prep", "tomato"), bound("prep"), op("finish", "u")], "finish");
    const { parent, child } = extractSubRecipe(impl, ["u"], productId("topping"), "topping");
    expect(child.nodes.map((n) => n.id).sort()).toEqual(["prep", "tomato", "u"]);
    expect(parent.nodes.map((n) => n.id).sort()).toEqual(["finish", "u"]);
    expect(graphIssues(child)).toEqual([]);
    expect(graphIssues(parent)).toEqual([]);
  });
});

it("checks each option binding in order, even when both name the same child input", () => {
  const node = choice("missing.out");
  const impl = recipe(
    [{ ...node, options: { ...node.options, plain: { qty: "10 g" }, other: choice("absent.stock").options.made } }],
    "u",
  );
  expect(dependencies(impl.nodes[0]!)).toEqual(["missing", "absent"]);
  expect(graphIssues(impl)).toEqual([
    "dish/u: bind base from unknown node missing.out",
    "dish/u: bind base from unknown node absent.stock",
  ]);
});

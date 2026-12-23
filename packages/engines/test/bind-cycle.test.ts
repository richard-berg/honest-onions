// Target: packages/engines/test/bind-cycle.test.ts
import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { extractSubRecipe, graphIssues } from "../src/core/index.ts";

// #490: a `bind`'s `from` is a data edge of the recipe graph, on a use and on a choice option.

const op = (id: string, ...inputs: string[]) => ({ id, kind: "op", technique: "mix", in: inputs, text: id });
const input = (id: string) => ({ id, kind: "input", product: id, qty: "100 g" });
const use = (from: string) => ({
  id: "u",
  kind: "use",
  product: "sauce",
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
      product: "sauce",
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
    produces: [{ port: "out", product: "dish" }],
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
    const { parent, child } = extractSubRecipe(impl, ["u"], "topping");
    expect(child.nodes.map((n) => n.id).sort()).toEqual(["prep", "tomato", "u"]);
    expect(parent.nodes.map((n) => n.id).sort()).toEqual(["finish", "u"]);
    expect(graphIssues(child)).toEqual([]);
    expect(graphIssues(parent)).toEqual([]);
  });
});

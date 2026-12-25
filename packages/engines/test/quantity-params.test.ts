import { Implementation } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { graphIssues } from "../src/core/index.ts";

function ingredientIssues(qty: string) {
  const impl = Implementation.parse({
    id: "soup",
    params: {
      texture: { kind: "state", default: "smooth" },
      batch: { kind: "scale", default: "500 g" },
      amount: { kind: "quantity", default: "250 g" },
    },
    produces: [{ port: "out", product: "soup" }],
    nodes: [
      { id: "peas", kind: "input", product: "peas", qty },
      { id: "broth", kind: "use", product: "broth", qty, measured: "after", select: { buy: {} } },
      { id: "mix", kind: "op", technique: "mix", text: "Mix.", in: ["peas", "broth"] },
    ],
    outputs: { out: { from: "mix" } },
  });
  return graphIssues(impl);
}

describe("ingredient quantity references on inputs and uses", () => {
  it("reports each node that uses a state param as a quantity", () => {
    expect(ingredientIssues("$texture")).toEqual([
      "soup/peas: state param $texture is not a quantity",
      "soup/broth: state param $texture is not a quantity",
    ]);
  });

  it.each(["$batch", "$amount"])("accepts %s as a quantity", (qty) => {
    expect(ingredientIssues(qty)).toEqual([]);
  });

  it("keeps the unknown param issue for a missing reference", () => {
    expect(ingredientIssues("$missing")).toEqual([
      "soup/peas: unknown param $missing",
      "soup/broth: unknown param $missing",
    ]);
  });
});

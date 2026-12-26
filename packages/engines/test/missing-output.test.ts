import { Implementation } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { graphIssues, unusableRecipe } from "../src/core/index.ts";

it("reports each missing output once, before other recipe graph issues", () => {
  const impl = Implementation.parse({
    id: "stock",
    produces: [
      { port: "broth", product: "stock" },
      { port: "solids", product: "vegetables" },
      { port: "constructor", product: "fat" },
    ],
    params: { amount: { kind: "scale", default: "lots" } },
    nodes: [],
    outputs: { broth: { from: "water" } },
  });
  const missing = ["stock: produces port solids has no output", "stock: produces port constructor has no output"];
  const badDefault = 'stock: param amount default "lots" is not a quantity';
  expect(unusableRecipe(impl).issues).toEqual([...missing, badDefault]);
  expect(graphIssues(impl)).toEqual([...missing, "stock: output broth from unknown node water", badDefault]);
});

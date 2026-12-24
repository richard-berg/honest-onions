import { Implementation, canonicalForm, canonicalJson } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { type Recipe, merge } from "../src/core/index.ts";

function bread(...additions: string[]): Recipe {
  const inputs = ["flour", "water", ...additions];
  return {
    implementation: Implementation.parse({
      id: "bread",
      params: {},
      produces: [{ port: "loaf", product: "bread" }],
      nodes: [
        ...inputs.map((id) => ({ id, kind: "input", product: id, qty: "10 g" })),
        { id: "mix", kind: "op", technique: "mix", in: inputs, text: "Mix." },
      ],
      outputs: { loaf: { from: "mix" } },
    }),
    lock: {},
  };
}

const content = (recipe: Recipe) =>
  canonicalJson({ implementation: canonicalForm(recipe.implementation), lock: recipe.lock });

it("keeps shared additions once and orders nodes and mix inputs the same when the sides swap", () => {
  const base = bread();
  const withOil = bread("salt", "oil");
  const withYeast = bread("salt", "yeast");
  const forward = merge(base, withOil, withYeast);
  const reverse = merge(base, withYeast, withOil);

  expect(forward.conflicts).toEqual([]);
  expect(reverse.conflicts).toEqual([]);
  expect(content(reverse.draft)).toBe(content(forward.draft));
  const inputs = ["flour", "water", "salt", "oil", "yeast"];
  const { nodes } = forward.draft.implementation;
  expect(nodes.map((node) => node.id)).toEqual([...inputs, "mix"]);
  expect(nodes.at(-1)).toMatchObject({ in: inputs });
});

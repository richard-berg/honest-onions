import { type InItem, Implementation, canonicalForm } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { type Recipe, applyDiff, diff, renderDiff } from "../src/core/index.ts";

function dough(inputs: InItem[]): Recipe {
  const implementation = Implementation.parse({
    id: "dough",
    params: {},
    produces: [{ port: "out", product: "dough" }],
    nodes: [
      { id: "flour", kind: "input", product: "flour" },
      { id: "water", kind: "input", product: "water", qty: "60 g" },
      { id: "mix", kind: "op", technique: "mix", in: inputs, text: "Mix." },
    ],
    outputs: { out: { from: "mix" } },
  });
  return { implementation: canonicalForm(implementation), lock: {} };
}

it("tracks the second flour draw when it moves before water and its quantity changes", () => {
  const firstDraw = { from: "flour", qty: "80 g" };
  const before = dough([firstDraw, "water", { from: "flour", qty: "20 g" }]);
  const after = dough([firstDraw, { from: "flour", qty: "15 g" }, "water"]);
  const delta = diff(before, after);

  const flour = { type: "edge", node: "mix", kind: "op", key: "flour" };
  const secondFlour = { ...flour, index: 1 };
  const water = { type: "edge", node: "mix", kind: "op", key: "water" };
  expect(delta.changes).toEqual([
    {
      change: "changed",
      entity: secondFlour,
      fields: { qty: { from: "20 g", to: "15 g" } },
    },
  ]);
  expect(delta.order).toEqual([
    {
      list: { list: "in", node: "mix", kind: "op" },
      from: [flour, water, secondFlour],
      to: [flour, secondFlour, water],
      reordered: true,
    },
  ]);
  expect(renderDiff(delta)).toBe('~ edge mix ← flour #2: qty "20 g" → "15 g"\n~ order of mix in');
  expect(applyDiff(before, delta)).toEqual(after);
  expect(applyDiff(after, diff(after, before))).toEqual(before);
});

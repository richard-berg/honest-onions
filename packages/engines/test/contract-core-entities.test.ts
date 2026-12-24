import { Implementation, canonicalForm } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { type Recipe, applyDiff, diff, merge } from "../src/core/index.ts";

function recipe(port: string, qty?: string): Recipe {
  const from = `split.${port}`;
  const implementation = Implementation.parse({
    id: "topping",
    params: {},
    produces: [{ port: "out", product: "topping" }],
    nodes: [
      { id: "milk", kind: "input", product: "milk", qty: "100 g" },
      { id: "split", kind: "op", technique: "skim", text: "Skim.", in: ["milk"], out: { [port]: {} } },
      { id: "whip", kind: "op", technique: "whip", text: "Whip.", in: [qty === undefined ? { from } : { from, qty }] },
    ],
    outputs: { out: { from: "whip" } },
  });
  return { implementation: canonicalForm(implementation), lock: {} };
}

it.each([
  { port: "Top", edge: { from: "split.Top" } },
  { port: "top", edge: "split.top" },
])("keeps the canonical edge when removing and restoring the quantity drawn from split.$port", ({ port, edge }) => {
  const measured = recipe(port, "100 %");
  const whole = recipe(port);
  expect(whole.implementation.nodes.at(-1)).toMatchObject({ in: [edge] });

  const removal = diff(measured, whole);
  expect(removal.changes).toEqual([
    {
      change: "changed",
      entity: { type: "edge", node: "whip", kind: "op", key: `split.${port}` },
      fields: { qty: { from: "100 %" } },
    },
  ]);
  expect(applyDiff(measured, removal)).toEqual(whole);
  expect(applyDiff(whole, diff(whole, measured))).toEqual(measured);
});

it("applies an empty diff to a recipe whose input needs object form", () => {
  const whole = recipe("Top");
  expect(applyDiff(whole, diff(whole, whole))).toEqual(whole);
});

it("merges an unchanged recipe whose input needs object form without conflicts", () => {
  const whole = recipe("Top");
  expect(merge(whole, whole, whole)).toEqual({ draft: whole, conflicts: [] });
});

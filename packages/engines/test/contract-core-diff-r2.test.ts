import { Implementation, type InputNode, canonicalForm, canonicalJson } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { type FieldChange, type Recipe, applyDiff, diff, renderDiff } from "../src/core/index.ts";

function lemonZest(equivalent?: InputNode["equivalent"]): Recipe {
  const implementation = Implementation.parse({
    id: "lemon-zest",
    params: {},
    produces: [{ port: "out", product: "lemon-zest" }],
    nodes: [
      {
        id: "lemon",
        kind: "input",
        product: "lemon",
        qty: "~1 {lemon}",
        measured: "before",
        ...(equivalent ? { equivalent } : {}),
      },
      { id: "zest", kind: "op", technique: "zest", in: ["lemon"], text: "Zest the lemon." },
    ],
    outputs: { out: { from: "zest" } },
  });
  return { implementation: canonicalForm(implementation), lock: {} };
}

function expectChange(before: Recipe, after: Recipe, equivalent: FieldChange, rendered: string) {
  const delta = diff(before, after);
  expect(delta.changes).toStrictEqual([
    {
      change: "changed",
      entity: { type: "node", node: "lemon", kind: "input" },
      fields: { equivalent },
    },
  ]);
  expect(delta.order).toEqual([]);
  expect(renderDiff(delta)).toBe(`~ node lemon: equivalent ${rendered}`);
  expect(applyDiff(before, delta)).toStrictEqual(after);
}

const estimate: InputNode["equivalent"] = { qty: "2 [tsp_us]", measured: "after" };

it("corrects the source's zest quantity without changing the amount of lemon to buy", () => {
  const corrected: InputNode["equivalent"] = { qty: "3 [tsp_us]", measured: "after" };
  const before = lemonZest(estimate);
  const after = lemonZest(corrected);

  expectChange(
    before,
    after,
    { from: estimate, to: corrected },
    `${canonicalJson(estimate)} → ${canonicalJson(corrected)}`,
  );
  expectChange(
    after,
    before,
    { from: corrected, to: estimate },
    `${canonicalJson(corrected)} → ${canonicalJson(estimate)}`,
  );
});

it("changes the whole equivalent when only its measuring basis changes", () => {
  const revised: InputNode["equivalent"] = { qty: "2 [tsp_us]", measured: "before" };
  const before = lemonZest(estimate);
  const after = lemonZest(revised);

  expectChange(
    before,
    after,
    { from: estimate, to: revised },
    `${canonicalJson(estimate)} → ${canonicalJson(revised)}`,
  );
  expectChange(
    after,
    before,
    { from: revised, to: estimate },
    `${canonicalJson(revised)} → ${canonicalJson(estimate)}`,
  );
});

it("adds and removes the source's equivalent on the same lemon input", () => {
  const plain = lemonZest();
  const recorded = lemonZest(estimate);

  expectChange(plain, recorded, { to: estimate }, `(absent) → ${canonicalJson(estimate)}`);
  expectChange(recorded, plain, { from: estimate }, `${canonicalJson(estimate)} → (absent)`);
});

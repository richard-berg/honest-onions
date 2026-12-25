import { Implementation, canonicalJson } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { type Recipe, merge } from "../src/core/index.ts";

function recipe(id: string, lockDigit: string, ...ports: string[]): Recipe {
  return {
    implementation: Implementation.parse({
      id,
      params: {},
      produces: ports.map((port) => ({ port, product: port })),
      nodes: [
        {
          id: "broth",
          kind: "use",
          product: "broth",
          qty: "1 L",
          measured: "after",
          select: { implementation: "broth" },
        },
        { id: "rice", kind: "input", product: "rice", qty: "100 g" },
      ],
      outputs: Object.fromEntries(ports.map((port) => [port, { from: port }])),
    }),
    lock: { broth: `sha-256:${lockDigit.repeat(64)}` },
  };
}

const base = recipe("base", "a", "broth", "rice");
const alpha = recipe("alpha", "b", "broth");
const beta = recipe("beta", "b", "rice");

it.each([
  { ours: alpha, theirs: beta },
  { ours: beta, theirs: alpha },
])(
  "restores the base recipe and Lock under $ours.implementation.id when the forks remove all outputs",
  ({ ours, theirs }) => {
    const before = canonicalJson([base, ours, theirs]);
    const { draft, conflicts } = merge(base, ours, theirs);

    expect(canonicalJson([base, ours, theirs])).toBe(before);
    expect(conflicts).toMatchObject([{ class: "invalid" }]);
    expect(draft).toEqual({
      implementation: { ...base.implementation, id: ours.implementation.id },
      lock: base.lock,
    });
  },
);

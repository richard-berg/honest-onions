import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { allergens, buildLibrary, expand, graphIssues } from "../src/core/index.ts";

function dough(reverse = false) {
  const buy = (id: string, product: string) => ({
    id,
    kind: "use",
    product,
    qty: "10 g",
    measured: "after",
    select: { buy: {} },
  });
  const mix = (inputs: string[]) => ({ id: "mix", kind: "op", technique: "mix", text: "Mix.", in: inputs });
  const inputs = [
    {
      id: "starter",
      kind: "use",
      product: "starter",
      qty: "20 g",
      measured: "after",
      select: { implementation: "starter" },
    },
    buy("flour", "spelt-flour"),
    buy("rye", "rye-flour"),
  ];
  if (reverse) inputs.reverse();

  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: "wheat-flour", name: "Wheat flour", allergens: ["wheat", "gluten"] },
      { id: "spelt-flour", name: "Spelt flour", is_a: ["wheat-flour"], allergens: ["wheat"] },
      { id: "rye-flour", name: "Rye flour", allergens: ["gluten"] },
      { id: "water", name: "Water" },
      { id: "starter", name: "Starter", allergens: ["gluten"] },
      { id: "dough", name: "Dough" },
    ],
    implementations: [
      {
        id: "starter",
        produces: [{ port: "out", product: "starter" }],
        params: { batch: { kind: "scale", default: "20 g" } },
        nodes: [
          buy("flour", "spelt-flour"),
          { id: "water", kind: "input", product: "water", qty: "10 g" },
          mix(["flour", "water"]),
        ],
        outputs: { out: { from: "mix" } },
      },
      {
        id: "dough",
        produces: [{ port: "out", product: "dough" }],
        params: {},
        nodes: [...inputs, mix(inputs.map((node) => node.id))],
        outputs: { out: { from: "mix" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);
  expect(lib.issues).toEqual([]);
  for (const impl of bundle.implementations) expect(graphIssues(impl)).toEqual([]);
  const exp = expand(lib, "dough");
  expect(exp.issues).toEqual([]);
  return { exp, lib };
}

describe("allergen provenance in a composed dough", () => {
  const bothFlours = [
    ["gluten", ["rye-flour", "spelt-flour"]],
    ["wheat", ["spelt-flour"]],
  ];

  it("lists each bought flour once per allergen in the same order for either input order", () => {
    for (const reverse of [false, true]) {
      const { exp, lib } = dough(reverse);
      expect([...allergens(exp, lib)]).toEqual(bothFlours);
    }
  });

  it.each(["flour", "starter/flour"])("keeps spelt from the other occurrence when excluding %s", (excluded) => {
    const { exp, lib } = dough();
    expect([...allergens(exp, lib, (path) => path !== excluded)]).toEqual(bothFlours);
  });

  it("removes spelt and its wheat allergen but keeps rye's gluten when both spelt paths are excluded", () => {
    const { exp, lib } = dough();
    const include = (path: string) => path !== "flour" && path !== "starter/flour";
    expect([...allergens(exp, lib, include)]).toEqual([["gluten", ["rye-flour"]]]);
  });

  it("counts wheat once when the starter's flour declares it and inherits it", () => {
    const { exp, lib } = dough();
    expect([...allergens(exp, lib, (path) => path === "starter/flour")]).toEqual([
      ["gluten", ["spelt-flour"]],
      ["wheat", ["spelt-flour"]],
    ]);
  });
});

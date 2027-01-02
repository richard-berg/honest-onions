import { productId, techniqueId } from "./references.ts";
import { Bundle, FORMAT, type Node, type UseNode } from "@honestonions/recipe-schema";
import { expect, it } from "vitest";
import { allergens, buildLibrary, expand, graphIssues } from "../src/core/index.ts";

const tea: UseNode = {
  id: "tea",
  kind: "use",
  product: productId("tea"),
  qty: "1 {mug}",
  measured: "after",
  select: { implementation: "make-tea" },
};

function drink(id: string, nodes: Node[]) {
  return {
    id,
    produces: [{ port: "out", product: productId("drink") }],
    params: {},
    nodes,
    outputs: { out: { from: "tea" } },
  };
}

const bundle = Bundle.parse({
  format: FORMAT,
  products: [
    { id: productId("milk"), slug: "milk", name: "Milk", allergens: ["dairy"] },
    { id: productId("almond-milk"), slug: "almond-milk", name: "Almond milk", allergens: ["tree-nut"] },
    { id: productId("soy-milk"), slug: "soy-milk", name: "Soy milk", allergens: ["soy"] },
    { id: productId("black-tea"), slug: "black-tea", name: "Black tea" },
    { id: productId("tea"), slug: "tea", name: "Tea" },
    { id: productId("drink"), slug: "drink", name: "Drink" },
  ],
  implementations: [
    {
      id: "make-tea",
      produces: [{ port: "out", product: productId("tea") }],
      params: { mugs: { kind: "scale", default: "1 {mug}" } },
      nodes: [
        { id: "base", kind: "input", product: productId("black-tea"), qty: "200 mL" },
        { id: "milk", kind: "input", product: productId("milk"), open: true },
        { id: "mix", kind: "op", technique: techniqueId("mix"), in: ["base", "milk"], text: "Stir." },
      ],
      outputs: { out: { from: "mix" } },
    },
    drink("almond-tea", [
      { id: "source", kind: "input", product: productId("almond-milk"), qty: "20 mL" },
      { ...tea, bind: { milk: { from: "source" } } },
    ]),
    drink("soy-tea", [{ ...tea, bind: { milk: { product: productId("soy-milk"), qty: "20 mL" } } }]),
    drink("plain-tea", [tea]),
  ],
});

it("traces an open milk input's allergens to its bought source and omits it when unbound", () => {
  const lib = buildLibrary([bundle]);
  expect(lib.issues).toEqual([]);
  for (const impl of bundle.implementations) expect(graphIssues(impl)).toEqual([]);

  const almond = expand(lib, "almond-tea");
  expect(almond.issues).toEqual([]);
  expect(almond.nodes.find((n) => n.path === "tea/milk")).toMatchObject({ boundFrom: "source" });
  expect([...allergens(almond, lib)]).toEqual([["tree-nut", [productId("almond-milk")]]]);
  expect([...allergens(almond, lib, (path) => path !== "source")]).toEqual([]);

  const soy = expand(lib, "soy-tea");
  expect(soy.issues).toEqual([]);
  expect(soy.nodes.find((n) => n.path === "tea/milk")).toMatchObject({ product: productId("soy-milk") });
  expect([...allergens(soy, lib)]).toEqual([["soy", [productId("soy-milk")]]]);

  const plain = expand(lib, "plain-tea");
  expect(plain.issues).toEqual([]);
  expect(plain.dropped).toContainEqual(expect.objectContaining({ path: "tea/milk", reason: "unbound-open-input" }));
  expect([...allergens(plain, lib)]).toEqual([]);
});

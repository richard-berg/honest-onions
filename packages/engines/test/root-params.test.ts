// Target: packages/engines/test/root-params.test.ts
import { productId, techniqueId } from "./references.ts";
import { Bundle, displayQuantity, type Implementation } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, expand } from "../src/core/index.ts";

const bundle = Bundle.parse({
  format: "recipe-graph/2.0",
  products: [
    { id: productId("flour"), slug: "flour", name: "flour" },
    { id: productId("salt"), slug: "salt", name: "salt" },
    { id: productId("water"), slug: "water", name: "water" },
    { id: productId("brine"), slug: "brine", name: "brine" },
  ],
  implementations: [
    {
      id: "brine",
      produces: [{ port: "out", product: productId("brine") }],
      params: {
        a: { kind: "quantity", default: "100 g" },
        b: { kind: "quantity", default: "10 g" },
        doneness: { kind: "state", default: "firm" },
      },
      nodes: [
        { id: "flour", kind: "input", product: productId("flour"), qty: "$a" },
        { id: "salt", kind: "input", product: productId("salt"), qty: "$b" },
        { id: "water", kind: "input", product: productId("water"), qty: "100 g" },
        { id: "mix", kind: "op", technique: techniqueId("mix"), text: "Mix.", in: ["flour", "salt", "water"] },
      ],
      outputs: { out: { from: "mix" } },
    },
  ],
});
const lib = buildLibrary([bundle]);
const brine: Implementation | undefined = lib.implementations.get("brine");

const amounts = (params: Record<string, string>) => {
  const exp = expand(lib, "brine", { params });
  const of = (path: string) => {
    const qty = exp.nodes.find((n) => n.path === path)?.qty;
    return qty === undefined ? undefined : displayQuantity(qty);
  };
  return { flour: of("flour"), salt: of("salt"), water: of("water"), issues: exp.issues };
};

describe("setting one of the root recipe's params", () => {
  it("has the fixture it expects", () => {
    expect(brine).toBeDefined();
    expect(amounts({})).toEqual({ flour: "100 g", salt: "10 g", water: "100 g", issues: [] });
  });

  it("scales the other params along with the set one", () => {
    expect(amounts({ a: "200 g" })).toEqual({ flour: "200 g", salt: "20 g", water: "200 g", issues: [] });
  });

  it("keeps each set param at the value asked for", () => {
    expect(amounts({ a: "200 g", b: "30 g" })).toMatchObject({ flour: "200 g", salt: "30 g", issues: [] });
  });

  it("reports a zero amount and leaves the recipe at its defaults", () => {
    expect(amounts({ a: "0 g" })).toEqual({
      flour: "100 g",
      salt: "10 g",
      water: "100 g",
      issues: ["param a=0 g is not above zero"],
    });
  });

  it("reports a name the recipe has no param for", () => {
    expect(amounts({ c: "2 g" }).issues).toEqual(["unknown param c"]);
  });

  it("reports a value in another measure", () => {
    expect(amounts({ a: "2 [cup_us]" }).issues).toEqual(["param a=2 [cup_us] not comparable with default 100 g"]);
  });
});

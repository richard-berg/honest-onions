// Target: packages/engines/test/inline-params.test.ts
import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Bundle, FORMAT, Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, graphIssues, inlineWithLineage } from "../src/core/index.ts";

// What inlining copies from a sub-recipe is a recipe on its own, at every factor.

const input = (id: string, qty: string, extra: object = {}) => ({
  id,
  kind: "input",
  product: productId(id),
  qty,
  ...extra,
});
const op = (id: string, inputs: unknown[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("mix"),
  in: inputs,
  text: id,
  ...extra,
});
const kid = (nodes: unknown[], from: string, extra: object = {}, scale = "500 g") =>
  Implementation.parse({
    id: "kid",
    produces: [{ port: "out", product: productId("kid") }],
    params: { w: { kind: "scale", default: scale } },
    nodes,
    outputs: { out: { from, ...extra } },
  });
const parent = (qty: string, more: unknown[] = []) =>
  Implementation.parse({
    id: "parent",
    produces: [{ port: "out", product: productId("parent") }],
    params: {},
    nodes: [
      { id: "k", kind: "use", product: productId("kid"), qty, measured: "after", select: { implementation: "kid" } },
      ...more,
      op("bake", ["k", ...more.map((n) => (n as { id: string }).id)]),
    ],
    outputs: { out: { from: "bake" } },
  });
const inline = (child: Implementation, into: Implementation) =>
  inlineWithLineage(into, "k", buildLibrary([Bundle.parse({ format: FORMAT, implementations: [child, into] })]))
    .implementation;
const node = (impl: Implementation, id: string) => impl.nodes.find((n) => n.id === id);

describe("inlining a sub-recipe", () => {
  const plain = kid([input("flour", "$w"), op("mix", ["flour"])], "mix");

  it.each(["500 g", "1000 g"])("turns a param ref into the amount the use asks for (%s)", (qty) => {
    const out = inline(plain, parent(qty));
    expect(node(out, "flour")).toMatchObject({ qty });
    expect(graphIssues(out)).toEqual([]);
  });

  it("scales equivalent amounts and an op's output amounts, but not a fixed input's", () => {
    const child = kid(
      [
        input("flour", "500 g", { equivalent: { qty: "4 [cup_us]" } }),
        input("salt", "5 g", { scaling: "fixed", equivalent: { qty: "1 [tsp_us]" } }),
        op("mix", ["flour", "salt"], { out: { dough: { qty: "500 g" } } }),
      ],
      "mix",
    );
    const out = inline(child, parent("1000 g"));
    expect(node(out, "flour")).toMatchObject({ qty: "1000 g", equivalent: { qty: "8 [cup_us]" } });
    expect(node(out, "salt")).toMatchObject({ qty: "5 g", equivalent: { qty: "1 [tsp_us]" } });
    expect(node(out, "mix")).toMatchObject({ out: { dough: { qty: "1000 g" } } });
  });

  it("leaves a step's shares and remainder outputs as they are", () => {
    const shares = { dough: { qty: "50 %" }, rest: { qty: "remainder" } };
    const child = kid([input("flour", "500 g"), op("mix", ["flour"], { out: shares })], "mix");
    expect(node(inline(child, parent("1000 g")), "mix")).toMatchObject({ out: shares });
  });

  it.each(["500 g", "1000 g"])("turns a param ref in a step's output into the amount asked for (%s)", (qty) => {
    const child = kid([input("flour", "$w"), op("mix", ["flour"], { out: { dough: { qty: "$w" } } })], "mix");
    expect(node(inline(child, parent(qty)), "mix")).toMatchObject({ out: { dough: { qty } } });
  });

  it("keeps the sub-recipe's output storage on the step that makes it", () => {
    const storage = [{ condition: "fridge", max: "1 d" }];
    const child = kid([input("flour", "500 g"), op("mix", ["flour"])], "mix", { storage });
    expect(node(inline(child, parent("500 g")), "mix")).toMatchObject({ storage });
  });

  it("leaves a step's own storage over the output's", () => {
    const own = [{ condition: "fridge", max: "2 d" }];
    const child = kid([input("flour", "500 g"), op("mix", ["flour"], { storage: own })], "mix", {
      storage: [{ condition: "fridge", max: "1 d" }],
    });
    expect(node(inline(child, parent("500 g")), "mix")).toMatchObject({ storage: own });
  });

  it("renames past an id the parent already has", () => {
    const out = inline(plain, parent("500 g", [input("flour", "1 g"), input("k_flour", "2 g")]));
    const ids = out.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(graphIssues(out)).toEqual([]);
  });

  it("refuses a recipe the parent couldn't hold", () => {
    const rated = kid([input("flour", "100 g per {guest}"), op("mix", ["flour"])], "mix", {}, "4 {guest}");
    expect(() => inline(rated, parent("4 {guest}"))).toThrow(/^inline: /);
  });
});

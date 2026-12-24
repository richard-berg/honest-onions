import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { allergens, buildLibrary, expand, graphIssues } from "../src/core/index.ts";

const bundle = Bundle.parse({
  format: FORMAT,
  products: [
    { id: "peanut-butter", name: "Peanut butter", allergens: ["peanut"] },
    { id: "oil", name: "Oil" },
    { id: "dressing", name: "Dressing" },
  ],
  implementations: [
    {
      id: "dressing",
      produces: [{ port: "out", product: "dressing" }],
      params: {},
      nodes: [
        {
          id: "base",
          kind: "choice",
          default: "",
          options: {
            "": { product: "peanut-butter", qty: "10 g" },
            oil: { product: "oil", qty: "10 g" },
          },
        },
      ],
      outputs: { out: { from: "base" } },
    },
  ],
});
const lib = buildLibrary([bundle]);

describe("allergens of a plain choice with an empty option key", () => {
  it.each([
    { by: "default", opts: {} },
    { by: "cook", opts: { choose: { base: "" } } },
  ])("traces peanut to the bought peanut butter when selected by $by", ({ by, opts }) => {
    expect(lib.issues).toEqual([]);
    for (const impl of bundle.implementations) expect(graphIssues(impl)).toEqual([]);
    const exp = expand(lib, "dressing", opts);
    expect(exp.issues).toEqual([]);
    expect(exp.decisions).toMatchObject([{ path: "base", option: "", by }]);
    expect(exp.nodes).toMatchObject([{ path: "base", option: "", product: "peanut-butter" }]);
    expect([...allergens(exp, lib)]).toEqual([["peanut", ["peanut-butter"]]]);
  });

  it("leaves out peanut when the cook picks oil", () => {
    const exp = expand(lib, "dressing", { choose: { base: "oil" } });
    expect(exp.issues).toEqual([]);
    expect(exp.nodes).toMatchObject([{ path: "base", option: "oil", product: "oil" }]);
    expect([...allergens(exp, lib)]).toEqual([]);
  });

  it("leaves out peanut when the choice path is excluded", () => {
    const exp = expand(lib, "dressing");
    expect([...allergens(exp, lib, (path) => path !== "base")]).toEqual([]);
  });

  it("does not treat a missing selection as the empty key", () => {
    const exp = expand(lib, "dressing");
    const nodes = exp.nodes.map(({ option: _option, ...node }) => node);
    expect([...allergens({ ...exp, nodes, decisions: [] }, lib)]).toEqual([]);
  });
});

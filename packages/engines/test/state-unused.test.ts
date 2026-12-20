// Target: packages/engines/test/state-unused.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

// #130: an input that only steps skipped by a state guard draw is not needed, so it isn't bought.

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const unused = (id: string, opts = {}) =>
  expand(lib, id, opts)
    .dropped.filter((d) => d.reason === "state-unused")
    .map((d) => d.path)
    .sort();
const bought = (id: string, opts = {}) => {
  const list = shoppingList(expand(lib, id, opts), lib);
  return {
    parts: list.lines.flatMap((l) => [...l.parts, ...l.unquantified].map((p) => p.path)),
    optional: list.optional.map((o) => o.path),
  };
};

describe("inputs only skipped steps use", () => {
  const skippedRoots = ["roots/lemon", "roots/oil", "roots/pepper", "roots/salt", "roots/steam_water"];

  it("leaves the roots' seasoning and steaming water off the bourguignon's shopping list", () => {
    const { parts, optional } = bought("boeuf-bourguignon-chefsteps");
    for (const p of [...skippedRoots, "roots/mushrooms"]) {
      expect(parts).not.toContain(p);
      expect(optional).not.toContain(p);
    }
    expect(parts).toContain("roots/roots");
    expect(expand(lib, "boeuf-bourguignon-chefsteps").nodes.map((n) => n.path)).toEqual(
      expect.arrayContaining(["roots/ice", "roots/blanch_water", "steam_water"]),
    );
  });

  it("marks them unused, including the optional ones", () => {
    expect(unused("boeuf-bourguignon-chefsteps")).toEqual(expect.arrayContaining([...skippedRoots, "roots/mushrooms"]));
    const exp = expand(lib, "boeuf-bourguignon-chefsteps");
    for (const p of skippedRoots) expect(exp.nodes.map((n) => n.path)).not.toContain(p);
  });

  it("drops an optional input the cook includes when its only step is skipped", () => {
    const opts = { choose: { "roots/lemon": "include" } };
    expect(unused("boeuf-bourguignon-chefsteps", opts)).toContain("roots/lemon");
    expect(bought("boeuf-bourguignon-chefsteps", opts).parts).not.toContain("roots/lemon");
  });

  it("keeps them when the recipe runs on its own, steamed", () => {
    const { parts } = bought("baby-root-vegetables-chefsteps");
    expect(parts).toEqual(expect.arrayContaining(["salt", "pepper"]));
    expect(expand(lib, "baby-root-vegetables-chefsteps").nodes.map((n) => n.path)).toContain("steam_water");
    expect(unused("baby-root-vegetables-chefsteps")).toEqual([]);
  });
});

const impl = Implementation.parse({
  id: "guarded",
  produces: [{ port: "out", product: "dish" }],
  params: { stage: { kind: "state", default: "raw" } },
  nodes: [
    { id: "food", kind: "input", product: "food", qty: "100 g" },
    { id: "shared", kind: "input", product: "salt", qty: "2 g" },
    { id: "extra", kind: "input", product: "oil", qty: "3 g" },
    { id: "loose", kind: "input", product: "parsley", qty: "4 g" },
    { id: "mix", kind: "op", technique: "mix", text: "mix", in: ["food", "shared"] },
    {
      id: "finish",
      kind: "op",
      technique: "mix",
      text: "finish",
      in: ["mix", "shared", "extra"],
      when: { stage: "done" },
    },
  ],
  outputs: { out: { from: "finish" } },
});
const guarded = buildLibrary([{ format: "recipe-graph/0-draft", implementations: [impl] }]);
const paths = (stage: string) => expand(guarded, "guarded", { params: { stage } }).nodes.map((n) => n.path);

describe("a state guard's inputs", () => {
  it("keeps an input a running step also draws, and one nothing draws", () => {
    expect(paths("raw")).toEqual(expect.arrayContaining(["food", "shared", "loose", "mix"]));
    expect(paths("raw")).not.toContain("extra");
  });

  it("keeps everything when the step runs", () => {
    expect(paths("done")).toEqual(expect.arrayContaining(["food", "shared", "extra", "loose", "mix", "finish"]));
  });

  it("keeps the input a skipped step passes through", () => {
    const through = Implementation.parse({
      id: "through",
      produces: [{ port: "out", product: "dish" }],
      params: { stage: { kind: "state", default: "raw" } },
      nodes: [
        { id: "food", kind: "input", product: "food", qty: "100 g" },
        { id: "cook", kind: "op", technique: "cook", text: "cook", in: ["food"], when: { stage: "done" } },
      ],
      outputs: { out: { from: "cook" } },
    });
    const one = buildLibrary([{ format: "recipe-graph/0-draft", implementations: [through] }]);
    const exp = expand(one, "through");
    expect(exp.nodes.map((n) => n.path)).toEqual(["food"]);
    expect(exp.outputs).toEqual({ out: "food" });
  });
});

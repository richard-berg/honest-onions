// Ops that cite only an ingredient line: the eval aligns and scores them.
import { Bundle } from "@honestonions/recipe-schema";
import { loadLexicon, techniqueNames } from "@honestonions/techniques";
import { describe, expect, test } from "vitest";
import { bundleGraph, score, type ScoredGraph } from "../src/eval.ts";
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "../src/example.ts";
import { validateDraft } from "../src/validate.ts";

const verbs = techniqueNames(loadLexicon());

function example(): Bundle {
  const result = validateDraft(JSON.stringify(EXAMPLE_BUNDLE), EXAMPLE_SOURCE);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return Bundle.parse(result.bundle);
}

/** The example as a conversion that hid the mincing in the ingredient's prep. */
function unminced(): Bundle {
  const bundle = example();
  const [impl] = bundle.implementations;
  if (impl === undefined) throw new Error("no recipe");
  const nodes = impl.nodes.flatMap((n) => {
    if (n.id === "mince") return [];
    return n.id === "mix" && n.kind === "op" ? [{ ...n, in: ["soften", "garlic"], text: "Mix." }] : [n];
  });
  return { ...bundle, implementations: [{ ...impl, nodes }] };
}

describe("ingredient-line prep", () => {
  const gold = bundleGraph(example());

  test("a gold graph with prep steps scores 100% against itself", () => {
    const result = score(gold, example());
    for (const count of [result.ops, result.dataRecall, result.dataPrecision, result.orderRecall]) {
      expect(count.hit).toBe(count.total);
    }
    expect(result.ops).toEqual({ hit: 6, total: 6 });
    expect(result.dataRecall).toEqual({ hit: 7, total: 7 });
    expect(result.ingredientEdgeRecall).toEqual({ hit: 3, total: 3 });
  });

  test("a conversion that leaves the work in the ingredient misses the step and its edges", () => {
    const result = score(gold, unminced());
    expect(result.ops).toEqual({ hit: 5, total: 6 });
    expect(result.dataRecall).toEqual({ hit: 5, total: 7 });
    expect(result.dataPrecision).toEqual({ hit: 5, total: 6 });
  });

  test("a step from the source's steps that takes other food doesn't stand in for one on a line unless the verb matches", () => {
    const only: ScoredGraph = {
      ...gold,
      ops: [{ id: "mince", technique: "mince", text: "Mince.", steps: [], lines: [3] }],
    };
    const bundle = example();
    const [impl] = bundle.implementations;
    if (impl === undefined) throw new Error("no recipe");
    const cites = (technique: string): Bundle => ({
      ...bundle,
      implementations: [
        {
          ...impl,
          nodes: impl.nodes.map((n) =>
            n.id === "mince" && n.kind === "op"
              ? {
                  ...n,
                  technique: verbs.get(technique)!.id,
                  in: ["garlic", "butter"],
                  provenance: { spans: ["src-garlic-toast ingredient 3", "src-garlic-toast step 2"] },
                }
              : n,
          ),
        },
      ],
    });
    expect(score(only, cites("mince")).ops).toEqual({ hit: 1, total: 1 });
    expect(score(only, cites("stir")).ops).toEqual({ hit: 0, total: 1 });
  });

  test("another verb for the prep still counts when the step works on that line's food alone", () => {
    /** The example with its mincing renamed, and citing step 2 as well. */
    const renamed = (technique: string, takes: string[]): Bundle => {
      const bundle = example();
      return {
        ...bundle,
        implementations: bundle.implementations.map((impl) => ({
          ...impl,
          nodes: impl.nodes.map((n) =>
            n.id === "mince" && n.kind === "op"
              ? {
                  ...n,
                  technique: verbs.get(technique)!.id,
                  in: takes,
                  provenance: { spans: ["src-garlic-toast ingredient 3", "src-garlic-toast step 2"] },
                }
              : n,
          ),
        })),
      };
    };
    expect(score(gold, renamed("chop", ["garlic"])).ops).toEqual({ hit: 6, total: 6 });
    // It takes other food too, so it isn't the prep.
    expect(score(gold, renamed("chop", ["garlic", "butter"])).ops).toEqual({ hit: 5, total: 6 });
    // Its verb is one the gold graph has in that source step, so it is that step.
    expect(score(gold, renamed("spread", ["garlic"])).ops).toEqual({ hit: 5, total: 6 });
  });

  test("an amount matches by the source's own measure when the amount to buy is an estimate", () => {
    const bought = (qty: string, after: string): Bundle => {
      const bundle = example();
      return Bundle.parse({
        ...bundle,
        implementations: bundle.implementations.map((impl) => ({
          ...impl,
          nodes: impl.nodes.map((n) =>
            n.id === "garlic" ? { ...n, qty, measured: "before", equivalent: { qty: after, measured: "after" } } : n,
          ),
        })),
      });
    };
    const zest = bundleGraph(bought("~1 {clove}", "1 [tsp_us]"));
    expect(score(zest, bought("~2 {clove}", "1 [tsp_us]")).quantity).toEqual({ hit: 3, total: 3 });
    expect(score(zest, bought("~2 {clove}", "2 [tsp_us]")).quantity).toEqual({ hit: 2, total: 3 });
  });

  test("an ingredient belongs to the source step that takes it once prepped", () => {
    expect(gold.ingredients.find((i) => i.id === "garlic")?.steps).toEqual([2]);
  });
});

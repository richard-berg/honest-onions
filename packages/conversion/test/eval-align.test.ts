import { Bundle } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { bundleGraph, score } from "../src/eval.ts";
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "../src/example.ts";
import { validateDraft } from "../src/validate.ts";

const cites = (what: string) => ({ spans: [`src-garlic-toast ${what}`] });

const salt = (id: string, line: number, prep?: string) => ({
  id,
  kind: "input",
  product: "salt",
  qty: "1 [tsp_us]",
  ...(prep === undefined ? {} : { prep }),
  provenance: cites(`ingredient ${String(line)}`),
});

const mix = (id: string, from: readonly string[]) => ({
  id,
  kind: "op",
  technique: "mix",
  in: from,
  text: "Mix.",
  provenance: cites("step 1"),
});

/** The example's recipe with its nodes swapped for these. */
function bundleOf(nodes: readonly object[], last: string): Bundle {
  const example = validateDraft(JSON.stringify(EXAMPLE_BUNDLE), EXAMPLE_SOURCE);
  if (!example.ok) throw new Error(example.problems.join("\n"));
  const whole = Bundle.parse(example.bundle);
  const [impl] = whole.implementations;
  return Bundle.parse({ ...whole, implementations: [{ ...impl, nodes, outputs: { out: { from: last } } }] });
}

describe("alignment", () => {
  test("a graph scored against itself keeps look-alike steps and ingredients apart", () => {
    // Three steps with one verb in one source step, and an ingredient whose words are all in an earlier one's.
    const bundle = bundleOf(
      [
        salt("salt-for-water", 1, "for the water"),
        salt("salt", 2),
        mix("first", ["salt-for-water"]),
        mix("second", ["first", "salt"]),
        mix("third", ["second"]),
      ],
      "third",
    );
    const result = score(bundleGraph(bundle), bundle);
    expect(result.merged).toBe(0);
    expect(result.dataRecall).toEqual({ hit: 4, total: 4 });
    expect(result.dataPrecision).toEqual({ hit: 4, total: 4 });
  });

  test("a gold step the source doesn't say counts neither way", () => {
    const bundle = bundleOf([salt("salt", 1), mix("first", ["salt"])], "first");
    const gold = bundleGraph(bundle);
    const result = score({ ...gold, ops: [...gold.ops, { id: "rest", text: "rest", steps: [] }] }, bundle);
    expect(result.ops).toEqual({ hit: 1, total: 1 });
  });
});

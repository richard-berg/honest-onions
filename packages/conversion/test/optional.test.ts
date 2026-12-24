// What the source marks optional stays optional, and the eval scores it (#559).
import { buildLibrary, expand } from "@honestonions/engines/core";
import type { Bundle } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { bundleGraph, score, total, type ScoredGraph } from "../src/eval.ts";
import { analyzePrompt, buildPrompt, inferPrompt } from "../src/prompts.ts";
import { resultsTable } from "../src/report.ts";
import type { ConversionSource } from "../src/source.ts";
import { validateDraft } from "../src/validate.ts";

const SOURCE: ConversionSource = {
  id: "porridge",
  title: "Porridge",
  ingredients: ["1 cup oats", "2 tablespoons walnuts, chopped (optional)"],
  steps: ["Boil the oats. Fold in the walnuts, if using."],
};

const span = (what: string) => ({ spans: [`src-porridge ${what}`] });
const active = { attention: "active", duration: "1 min" };

interface Marks {
  readonly walnuts?: boolean;
  readonly chop?: boolean;
  readonly fold?: boolean;
  readonly foldIn?: readonly string[];
}

/** A model's reply for the source, with the given nodes marked optional. */
function reply({ walnuts = true, chop = true, fold = true, foldIn = ["boil", "chop"] }: Marks = {}): string {
  const mark = (on: boolean) => (on ? { optional: true } : {});
  return JSON.stringify({
    products: [
      { id: "oats", name: "oats" },
      { id: "walnuts", name: "walnuts" },
      { id: "porridge", name: "porridge" },
    ],
    implementations: [
      {
        id: "porridge",
        name: "Porridge",
        produces: [{ port: "out", product: "porridge" }],
        equipment: {},
        nodes: [
          { id: "oats", kind: "input", product: "oats", qty: "1 [cup_us]", provenance: span("ingredient 1") },
          {
            id: "walnuts",
            kind: "input",
            product: "walnuts",
            qty: "2 [tbs_us]",
            ...mark(walnuts),
            provenance: span("ingredient 2"),
          },
          {
            id: "boil",
            kind: "op",
            technique: "boil",
            in: ["oats"],
            text: "Boil {oats}.",
            time: active,
            provenance: span("step 1"),
          },
          {
            id: "chop",
            kind: "op",
            technique: "chop",
            in: ["walnuts"],
            text: "Chop {walnuts}.",
            time: active,
            ...mark(chop),
            provenance: span("ingredient 2"),
          },
          {
            id: "fold",
            kind: "op",
            technique: "fold",
            in: foldIn,
            text: "Fold in the walnuts.",
            time: active,
            ...mark(fold),
            provenance: span("step 1"),
          },
        ],
        outputs: { out: { from: "fold" } },
      },
    ],
  });
}

function converted(marks?: Marks): Bundle {
  const result = validateDraft(reply(marks), SOURCE);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return result.bundle;
}

function problems(marks: Marks): readonly string[] {
  const result = validateDraft(reply(marks), SOURCE);
  return result.ok ? [] : result.problems;
}

/** The converted recipe with one node's mark taken off, as a scorer may meet it. */
function unmarked(id: string): Bundle {
  const bundle = converted();
  const [impl] = bundle.implementations;
  if (impl === undefined) throw new Error("no recipe");
  const nodes = impl.nodes.map((n) => {
    if (n.id !== id) return n;
    const { optional: _optional, ...rest } = n;
    return rest;
  });
  return { ...bundle, implementations: [{ ...impl, nodes }] };
}

describe("a converted optional ingredient", () => {
  const library = buildLibrary([converted()]);
  const paths = (includeOptional: boolean): string[] => {
    const exp = expand(library, "porridge", { includeOptional });
    expect(exp.issues).toEqual([]);
    return exp.nodes.map((n) => n.path).sort();
  };

  test("leaves a whole recipe when omitted", () => {
    expect(paths(false)).toEqual(["boil", "oats"]);
    expect(expand(library, "porridge").outputs).toEqual({ out: "boil" });
  });

  test("brings its steps back when included", () => {
    expect(paths(true)).toEqual(["boil", "chop", "fold", "oats", "walnuts"]);
    expect(expand(library, "porridge", { includeOptional: true }).outputs).toEqual({ out: "fold" });
  });
});

describe("the omission check", () => {
  test("a step that only works on optional food must be optional", () => {
    expect(problems({ chop: false })).toEqual([expect.stringContaining("porridge/chop: works only on optional food")]);
  });

  test("an ingredient that only optional steps take must be optional", () => {
    expect(problems({ walnuts: false }).join("\n")).toContain("porridge/walnuts: lost");
  });

  test("an optional step must pass on the required food", () => {
    expect(problems({ foldIn: ["chop", "boil"] }).join("\n")).toContain("porridge/boil: lost");
  });
});

describe("what else an omission can break", () => {
  type Reply = { implementations: { nodes: Record<string, unknown>[]; outputs: unknown }[] };
  /** The usual reply with its nodes changed, checked. */
  const check = (change: (nodes: Record<string, unknown>[]) => void) => {
    const draft = JSON.parse(reply()) as Reply;
    for (const impl of draft.implementations) change(impl.nodes);
    return validateDraft(JSON.stringify(draft), SOURCE);
  };
  const problemsOf = (change: (nodes: Record<string, unknown>[]) => void) => {
    const result = check(change);
    return result.ok ? "" : result.problems.join("\n");
  };
  const preheat = (marks: object) => (nodes: Record<string, unknown>[]) => {
    nodes.push({
      id: "preheat",
      kind: "op",
      technique: "preheat",
      text: "Heat the oven.",
      time: active,
      provenance: { inferred: true },
      ...marks,
    });
    Object.assign(nodes.find((n) => n["id"] === "chop") ?? {}, { after: ["preheat"] });
  };
  /** The walnuts boiled with the oats, in the one required step. */
  const together = (text: string) => (nodes: Record<string, unknown>[]) => {
    nodes.splice(0, nodes.length, ...nodes.filter((n) => n["id"] !== "chop" && n["id"] !== "fold"));
    Object.assign(nodes.find((n) => n["id"] === "boil") ?? {}, { id: "fold", in: ["oats", "walnuts"], text });
  };

  test("a preheat that only optional steps wait for must be optional", () => {
    expect(problemsOf(preheat({}))).toContain("porridge/preheat: only optional steps wait for it");
    expect(problemsOf(preheat({ optional: true }))).toBe("");
  });

  test("a required step may take optional food, but not name it", () => {
    expect(problemsOf(together("Boil {oats}."))).toBe("");
    expect(problemsOf(together("Boil {oats} with {walnuts}."))).toContain("porridge/fold: its text names {walnuts}");
  });

  test("an optional step the source doesn't say is not judged", () => {
    const result = check(preheat({ optional: true }));
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(score(bundleGraph(converted()), result.bundle).optionalPrecision).toEqual({ hit: 3, total: 3 });
  });
});

describe("scoring optional", () => {
  const gold = bundleGraph(converted());

  test("a conversion that keeps every mark scores full precision and recall", () => {
    const result = score(gold, converted());
    expect(result.optionalPrecision).toEqual({ hit: 3, total: 3 });
    expect(result.optionalRecall).toEqual({ hit: 3, total: 3 });
  });

  test("a dropped mark lowers recall, and an invented one lowers precision", () => {
    const dropped = score(gold, unmarked("walnuts"));
    expect(dropped.optionalRecall).toEqual({ hit: 2, total: 3 });
    expect(dropped.optionalPrecision).toEqual({ hit: 2, total: 2 });
    const required: ScoredGraph = {
      ...gold,
      ops: gold.ops.map(({ optional: _optional, ...op }) => op),
      ingredients: gold.ingredients.map(({ optional: _optional, ...ingredient }) => ingredient),
    };
    const invented = score(required, converted());
    expect(invented.optionalPrecision).toEqual({ hit: 0, total: 3 });
    expect(invented.optionalRecall).toEqual({ hit: 0, total: 0 });
  });

  test("a corpus gold graph, with no lines cited, doesn't judge it", () => {
    const corpus: ScoredGraph = {
      ...gold,
      ops: gold.ops.map(({ lines: _lines, optional: _optional, ...op }) => op),
    };
    const result = score(corpus, converted());
    expect(result.optionalPrecision).toEqual({ hit: 0, total: 0 });
    expect(result.optionalRecall).toEqual({ hit: 0, total: 0 });
  });

  test("the table adds the counts up", () => {
    const scores = [score(gold, converted()), score(gold, unmarked("walnuts"))];
    expect(total(scores)?.optionalRecall).toEqual({ hit: 5, total: 6 });
    const records = scores.map((s) => ({ valid: true, firstTry: true, calls: 3, costUsd: 0, score: s }));
    expect(resultsTable([{ name: "m", records }])).toContain("| Optional precision / recall | 100.0% / 83.3% |");
  });
});

test("every stage says how to mark what is optional", () => {
  for (const messages of [analyzePrompt(SOURCE, []), buildPrompt(SOURCE, ""), inferPrompt(SOURCE, "")]) {
    expect(messages[1]?.content).toContain('"optional": true');
  }
});

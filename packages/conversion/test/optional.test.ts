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

function reply(): string {
  return JSON.stringify({
    products: [
      { slug: "oats", name: "oats" },
      { slug: "walnuts", name: "walnuts" },
      { slug: "porridge", name: "porridge" },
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

            provenance: span("ingredient 2"),
          },
          {
            id: "fold",
            kind: "op",
            technique: "fold",
            in: ["boil", "chop"],
            text: "Fold in the walnuts.",
            time: active,

            provenance: span("step 1"),
          },
          {
            id: "topping",
            kind: "choice",
            default: "omit",
            options: {
              include: { inline: ["walnuts", "chop", "fold"], result: "fold" },
              omit: { inline: [], result: "boil" },
            },
            provenance: span("step 1"),
          },
        ],
        outputs: { out: { from: "topping" } },
      },
    ],
  });
}

function converted(): Bundle {
  const result = validateDraft(reply(), SOURCE);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return result.bundle;
}

function unmarked(id: string): Bundle {
  const bundle = converted();
  const choice = bundle.implementations[0]!.nodes.find((n) => n.kind === "choice")!;
  const option = choice.options["include"]!;
  if ("inline" in option) option.inline = option.inline.filter((n) => n !== id);
  return bundle;
}

describe("a converted optional ingredient", () => {
  const library = buildLibrary([converted()]);
  const paths = (included: boolean): string[] => {
    const exp = expand(library, "porridge", { choose: { topping: included ? "include" : "omit" } });
    expect(exp.issues).toEqual([]);
    return exp.nodes.map((n) => n.path).sort();
  };

  test("leaves a whole recipe when omitted", () => {
    expect(paths(false)).toEqual(["boil", "oats"]);
    expect(expand(library, "porridge").outputs).toEqual({ out: "boil" });
  });

  test("brings its steps back when included", () => {
    expect(paths(true)).toEqual(["boil", "chop", "fold", "oats", "walnuts"]);
    expect(expand(library, "porridge", { choose: { topping: "include" } }).outputs).toEqual({ out: "fold" });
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

test("analysis identifies optional work and both graph stages require a single choice", () => {
  expect(analyzePrompt(SOURCE, [])[1]?.content).toContain('"optional": true');
  for (const messages of [buildPrompt(SOURCE, ""), inferPrompt(SOURCE, "")]) {
    expect(messages[1]?.content).toContain('"kind":"choice"');
    expect(messages[1]?.content).not.toContain('"optional": true');
  }
});

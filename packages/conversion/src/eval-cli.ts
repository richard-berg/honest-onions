// `pnpm --filter @honestonions/conversion eval [--corpus yamakata-r-100] [--gold <dir>]`: scores every cached
// conversion in research/data/conversions/ and prints a markdown table, a column per model and prompt version.
// Gold is the corpus's flow graphs, or with --gold a directory of hand-converted bundles of the corpus's
// recipes (one each, its Implementation id the title's slug). No model calls, and no recipe text in the output.
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { flowGraph, type CorpusRecipe } from "@honestonions/corpora";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import * as z from "zod";
import { bundleGraph, score, type ScoredGraph } from "./eval.ts";
import { resultsTable, type EvalRecord, type EvalRun } from "./report.ts";
import { slug } from "./source.ts";

const DATA = fileURLToPath(new URL("../../../research/data/", import.meta.url));

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { corpus: { type: "string", default: "yamakata-r-100" }, gold: { type: "string" } },
});

const corpusSchema = z.array(
  z.object({
    corpus: z.string(),
    id: z.string(),
    title: z.string(),
    url: z.string().optional(),
    ingredients: z.array(z.string()),
    steps: z.array(z.object({ number: z.number(), text: z.string() })),
    entities: z.array(z.object({ id: z.string(), tag: z.string(), text: z.string(), step: z.number() })),
    edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string() })),
  }),
);
const conversionSchema = z.object({
  bundle: z.unknown().optional(),
  failures: z.array(z.unknown()),
  calls: z.number(),
  costUsd: z.number(),
  seconds: z.number().optional(),
});

/** The corpus's gold graph, with its step numbers as the positions that provenance cites. */
function corpusGold(recipe: CorpusRecipe): ScoredGraph {
  const graph = flowGraph(recipe);
  const node = ({ id, text, step }: { id: string; text: string; step: number }) => ({
    id,
    text,
    steps: [recipe.steps.findIndex((s) => s.number === step) + 1],
  });
  return { ingredients: graph.ingredients.map(node), ops: graph.ops.map(node), edges: graph.edges };
}

/** The hand-converted gold graphs, by Implementation id. */
async function handGold(directory: string): Promise<Map<string, ScoredGraph>> {
  const byId = new Map<string, ScoredGraph>();
  for (const file of readdirSync(directory).filter((f) => f.endsWith(".json"))) {
    const bundle = Bundle.parse(parseStrictJson(await readFile(`${directory}/${file}`, "utf8")));
    byId.set(bundle.implementations[0]?.id ?? file, bundleGraph(bundle));
  }
  return byId;
}

/**
 * The gold graph of the recipe a conversion's file is for, failed or not; undefined when it has none, so the
 * conversion is left out. The file name starts with the corpus and recipe ids, and hand-converted bundles
 * name the recipe by the Implementation id the pipeline gives it (its title's slug).
 */
async function goldGraphs(): Promise<(file: string) => ScoredGraph | undefined> {
  const corpus = corpusSchema.parse(JSON.parse(await readFile(`${DATA}normalized/${values.corpus}.json`, "utf8")));
  const hand = values.gold === undefined ? undefined : await handGold(values.gold);
  const byName = corpus.flatMap((r) => {
    const graph = hand === undefined ? corpusGold({ ...r, url: r.url }) : hand.get(slug(r.title));
    return graph === undefined ? [] : [[`${slug(`${r.corpus}-${r.id}`)}-`, graph] as const];
  });
  return (file) =>
    byName.find(([name]) => file.startsWith(name) && /^[0-9a-f]{12}\.json$/.test(file.slice(name.length)))?.[1];
}

const gold = await goldGraphs();
const runs: EvalRun[] = [];
const root = `${DATA}conversions/`;
for (const model of existsSync(root) ? readdirSync(root).sort() : []) {
  for (const prompt of readdirSync(`${root}${model}`).sort()) {
    const records: EvalRecord[] = [];
    for (const file of readdirSync(`${root}${model}/${prompt}`).sort()) {
      const graph = gold(file);
      if (graph === undefined) continue;
      const conversion = conversionSchema.parse(
        JSON.parse(await readFile(`${root}${model}/${prompt}/${file}`, "utf8")),
      );
      const bundle = conversion.bundle === undefined ? undefined : Bundle.parse(conversion.bundle);
      records.push({
        valid: bundle !== undefined,
        firstTry: bundle !== undefined && conversion.failures.length === 0,
        calls: conversion.calls,
        costUsd: conversion.costUsd,
        seconds: conversion.seconds,
        score: bundle === undefined ? undefined : score(graph, bundle),
      });
    }
    if (records.length > 0) runs.push({ name: `${model}, ${prompt}`, records });
  }
}
process.stdout.write(`${runs.length === 0 ? "No conversions to score." : resultsTable(runs)}\n`);

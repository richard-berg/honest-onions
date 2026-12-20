// `pnpm --filter @honestonions/conversion start --model <id> [--corpus yamakata-r-100] [--limit n] [--concurrency n]`: converts the
// local corpora (`pnpm --filter @honestonions/corpora start` first) to draft L2 bundles in research/data/, one
// file per (model, prompt version, recipe, source text), so a run resumes where it stopped. Needs
// OPENROUTER_API_KEY. Recipe text goes only to the model; nothing here is committed (ADR-016).
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import * as z from "zod";
import { openRouter } from "./openrouter.ts";
import { convert } from "./pipeline.ts";
import { PROMPT_VERSION } from "./prompts.ts";
import { slug, type ConversionSource } from "./source.ts";
import { meter, SpendLimitError } from "./spend.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DATA = `${ROOT}research/data/`;
const LEDGER = `${DATA}spend.jsonl`;

const corpusSchema = z.array(
  z.object({
    corpus: z.string(),
    id: z.string(),
    title: z.string(),
    url: z.string().optional(),
    ingredients: z.array(z.string()),
    steps: z.array(z.object({ text: z.string() })),
  }),
);
const ledgerLine = z.object({ costUsd: z.number() });

const { values } = parseArgs({
  // pnpm passes a literal "--" through.
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    model: { type: "string" },
    corpus: { type: "string", default: "yamakata-r-100" },
    limit: { type: "string", default: "1" },
    "retry-failed": { type: "boolean", default: false },
    concurrency: { type: "string", default: "1" },
  },
});
const apiKey = process.env["OPENROUTER_API_KEY"];
if (values.model === undefined || apiKey === undefined) throw new Error("need --model and OPENROUTER_API_KEY");

const spent = existsSync(LEDGER)
  ? (await readFile(LEDGER, "utf8"))
      .split("\n")
      .filter((line) => line !== "")
      .reduce((sum, line) => sum + ledgerLine.parse(JSON.parse(line)).costUsd, 0)
  : 0;

const model = values.model;
const complete = meter(openRouter({ apiKey, model, fetch }), {
  spentUsd: spent,
  record: (costUsd) =>
    appendFile(LEDGER, `${JSON.stringify({ at: new Date().toISOString(), model, costUsd })}\n`, "utf8"),
  warn: (total) => process.stderr.write(`WARNING: conversion spend has reached $${total.toFixed(2)}\n`),
});

// The fixtures' Products stand in for the registry until there is one (#57).
const knownProducts = [
  ...new Set(
    await Promise.all(
      readdirSync(`${ROOT}fixtures/recipes`)
        .filter((file) => file.endsWith(".json"))
        .map(async (file) => Bundle.parse(parseStrictJson(await readFile(`${ROOT}fixtures/recipes/${file}`, "utf8")))),
    ).then((bundles) => bundles.flatMap((bundle) => (bundle.products ?? []).map((product) => product.id))),
  ),
].sort();

const corpus = corpusSchema.parse(JSON.parse(await readFile(`${DATA}normalized/${values.corpus}.json`, "utf8")));
const directory = `${DATA}conversions/${slug(model)}/prompt-${PROMPT_VERSION}`;
await mkdir(directory, { recursive: true });

let converted = 0;
let failed = 0;
const queue = corpus.slice(0, Number(values.limit));

async function convertNext(): Promise<void> {
  for (let recipe = queue.shift(); recipe !== undefined; recipe = queue.shift()) {
    const source: ConversionSource = {
      id: slug(recipe.title),
      title: recipe.title,
      url: recipe.url,
      ingredients: recipe.ingredients,
      steps: recipe.steps.map((step) => step.text),
    };
    const hash = createHash("sha256").update(JSON.stringify(source)).digest("hex").slice(0, 12);
    const path = `${directory}/${slug(`${recipe.corpus}-${recipe.id}`)}-${hash}.json`;
    if (existsSync(path)) {
      const cached = z.object({ bundle: z.unknown().optional() }).parse(JSON.parse(await readFile(path, "utf8")));
      if (cached.bundle !== undefined || !values["retry-failed"]) continue;
    }
    try {
      const started = Date.now();
      const result = await convert(source, { complete, knownProducts });
      const seconds = Math.round((Date.now() - started) / 1000);
      await writeFile(path, `${JSON.stringify({ ...result, seconds }, null, 2)}\n`);
      if (result.bundle === undefined) failed += 1;
      else converted += 1;
      const outcome = result.bundle === undefined ? "FAILED" : "ok";
      process.stdout.write(`${outcome} ${source.id}: ${String(result.calls)} calls, $${result.costUsd.toFixed(4)}\n`);
    } catch (error) {
      if (error instanceof SpendLimitError) throw error;
      // A transport error isn't cached: the next run tries this recipe again.
      failed += 1;
      process.stderr.write(`ERROR ${source.id}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
}

await Promise.all(Array.from({ length: Math.max(1, Number(values.concurrency)) }, convertNext));
process.stdout.write(`converted ${String(converted)}, failed ${String(failed)}; outputs in ${directory}\n`);

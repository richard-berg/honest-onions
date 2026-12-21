// `pnpm --filter @honestonions/corpora start`: fetches each public corpus into research/data/ (git-ignored),
// reads the operator's Paprika export in place and fetches its source pages, caches each as normalized JSON,
// and prints the stats. Recipe text stays on this machine (ADR-016).
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { corpusStats, type CorpusRecipe } from "./corpus.ts";
import { flowGraph } from "./flow.ts";
import { paprikaCorpus, webCorpus } from "./library.ts";
import { politeFetcher } from "./polite.ts";
import { pickPages, rankSites } from "./sites.ts";
import { indexKey, parseYamakata, parseYamakataIndex } from "./yamakata.ts";

const DATA = fileURLToPath(new URL("../../../research/data/", import.meta.url));
// Pinned, so the stats and every later eval read the same text.
const YAMAKATA = "https://raw.githubusercontent.com/yamakata/recipe_dataset/6ce54d6cde1d272eb33f218491ab7296c9e776a0/";

const PAPRIKA = `${homedir()}/private/paprika/`;
/** Enough asked for that about 200 pages answer (#270), spread so that no site is most of them. */
const PAGES = 300;
const PAGES_PER_SITE = 25;

async function cached(url: string, name: string): Promise<Uint8Array> {
  const path = `${DATA}raw/${name}`;
  if (existsSync(path)) return readFile(path);
  const response = await fetch(url, { headers: { "user-agent": "HonestOnions/0.1 (+https://honestonions.org)" } });
  if (!response.ok) throw new Error(`${url}: HTTP ${String(response.status)}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await writeFile(path, bytes);
  return bytes;
}

async function yamakata(set: "r-100" | "r-200"): Promise<CorpusRecipe[]> {
  const index = parseYamakataIndex(strFromU8(await cached(`${YAMAKATA}${set}.json`, `${set}.json`)));
  const files = unzipSync(await cached(`${YAMAKATA}${set}.zip`, `${set}.zip`));
  const stems = Object.keys(files)
    .filter((path) => path.endsWith(".list") && !path.startsWith("__MACOSX"))
    .sort();
  return stems.map((path) => {
    const flow = files[path.replace(/list$/, "flow")];
    const list = files[path];
    if (list === undefined || flow === undefined) throw new Error(`${path}: no flow file`);
    const id = path.slice(path.lastIndexOf("/") + 1, -".list".length);
    return parseYamakata(
      { corpus: `yamakata-${set}`, id, entry: index.get(indexKey(id)) },
      strFromU8(list),
      strFromU8(flow),
    );
  });
}

/** A library source page, from the cache or fetched; undefined when it can't be had. */
async function page(url: string, get: ReturnType<typeof politeFetcher>): Promise<string | undefined> {
  const stem = `${DATA}raw/pages/${createHash("sha256").update(url).digest("hex")}`;
  if (existsSync(`${stem}.html`)) return readFile(`${stem}.html`, "utf8");
  if (existsSync(`${stem}.miss`)) return undefined;
  const fetched = await get(url);
  if ("html" in fetched) {
    await writeFile(`${stem}.html`, fetched.html);
    return fetched.html;
  }
  // A network failure or a rate limit may pass, so only the site's lasting answer is remembered.
  if (fetched.miss !== "network" && fetched.miss !== "HTTP 429") await writeFile(`${stem}.miss`, fetched.miss);
  return undefined;
}

/** The operator's library and the public pages it came from, when the export is on this machine. */
async function library(): Promise<CorpusRecipe[]> {
  const name = existsSync(PAPRIKA)
    ? (await readdir(PAPRIKA)).find((file) => file.endsWith(".paprikarecipes"))
    : undefined;
  if (name === undefined) {
    process.stderr.write(`no .paprikarecipes export in ${PAPRIKA}: skipping the library and its sites\n`);
    return [];
  }
  const retrieved = new Date().toISOString().slice(0, 10);
  const own = paprikaCorpus(await readFile(`${PAPRIKA}${name}`), retrieved);
  const sites = rankSites(own.recipes.flatMap((recipe) => recipe.url ?? []));
  const urls = pickPages(sites, PAGES, PAGES_PER_SITE);
  await mkdir(`${DATA}raw/pages`, { recursive: true });
  const get = politeFetcher({ fetch: (url, init) => fetch(url, init), sleep: (s) => delay(s * 1000) });
  const pages = await Promise.all(urls.map(async (url) => ({ url, html: await page(url, get) })));
  const web = webCorpus(
    pages.flatMap(({ url, html }) => (html === undefined ? [] : [{ url, html }])),
    retrieved,
  );
  await writeFile(`${DATA}normalized/paprika.json`, JSON.stringify(own.recipes));
  await writeFile(`${DATA}normalized/web.json`, JSON.stringify(web.recipes));
  await writeFile(
    `${DATA}normalized/sites.json`,
    JSON.stringify(sites.map((site) => ({ site: site.site, pages: site.urls.length }))),
  );
  process.stderr.write(
    `library: ${String(own.skipped)} entries unreadable; ${String(sites.length)} sites; ${String(urls.length)} pages asked for, ` +
      `${String(pages.filter((p) => p.html !== undefined).length)} fetched, ${String(web.skipped)} of them without a recipe\n`,
  );
  return [...own.recipes, ...web.recipes];
}

await mkdir(`${DATA}raw`, { recursive: true });
await mkdir(`${DATA}normalized`, { recursive: true });
const recipes: CorpusRecipe[] = [];
for (const set of ["r-100", "r-200"] as const) {
  const loaded = await yamakata(set);
  await writeFile(`${DATA}normalized/yamakata-${set}.json`, JSON.stringify(loaded));
  await writeFile(`${DATA}normalized/yamakata-${set}-graphs.json`, JSON.stringify(loaded.map(flowGraph)));
  recipes.push(...loaded);
}
const annotated = [...recipes];
recipes.push(...(await library()));
const header = "corpus | recipes | ingredient lines | steps | with times | with temperatures";
const lines = corpusStats(recipes).map((s) =>
  [s.corpus, s.recipes, s.ingredientLines, s.steps, s.recipesWithTimes, s.recipesWithTemperatures].join(" | "),
);
const edges = annotated.flatMap((recipe) => flowGraph(recipe).edges);
const count = (test: (edge: (typeof edges)[number]) => boolean): string => String(edges.filter(test).length);
lines.push(
  `gold edges: ${count((e) => e.label === "data" && e.via === undefined)} direct data, ` +
    `${count((e) => e.via === "eq")} eq, ${count((e) => e.via === "part")} part, ` +
    `${count((e) => e.via === "set")} set, ${count((e) => e.label === "after")} after`,
);
process.stdout.write(`${[header, ...lines].join("\n")}\n`);

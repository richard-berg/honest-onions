// The English Recipe Flow Graph corpus (yamakata/recipe_dataset): per recipe, a `.list` of tagged words
// (`step sentence word token POS tag`) and a `.flow` of labeled edges between them. Its license is unstated
// and its text is Allrecipes': local use only.
import { z } from "zod";
import type { CorpusEdge, CorpusEntity, CorpusRecipe, CorpusStep } from "./corpus.ts";

const indexSchema = z.array(z.object({ title: z.string(), url: z.string(), file: z.string().optional() }));

/** What the corpus's `r-100.json` or `r-200.json` says about one recipe. */
export interface IndexEntry {
  readonly title: string;
  readonly url: string;
}

/** What a file stem and an index title share: the file names drop punctuation the titles keep. */
export function indexKey(name: string): string {
  return name.replaceAll(/[^A-Za-z0-9]/g, "");
}

/** Maps each recipe's `indexKey` to its title and source URL. r-100 names no file: its stem is the title. */
export function parseYamakataIndex(json: string): Map<string, IndexEntry> {
  const entries = indexSchema.parse(JSON.parse(json));
  return new Map(
    entries.map(({ title, url, file }) => [indexKey(file?.replace(/\.flow$/, "") ?? title), { title, url }]),
  );
}

/** A file stem or index title as a name: no site suffix, and spaces for separators. */
function readable(title: string): string {
  return title.replace(/_recipe_(-_)?_?All_recipes_UK$/, "").replaceAll(/[_-]+/g, " ");
}

/** The fields of each line that isn't blank or an annotator's comment. */
function rows(source: string): string[][] {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(/\s+/));
}

/** A word's node id: its step, sentence, and position. */
function nodeId(fields: readonly (string | undefined)[]): string {
  if (fields.length !== 3 || !fields.every((field) => field !== undefined && /^\d+$/.test(field))) {
    throw new Error(`bad node id: ${fields.join(" ")}`);
  }
  return fields.join("-");
}

/** The mentions in a `.list`'s rows: each B-tagged word, joined with the I-tagged words after it. */
function mentions(list: readonly string[][]): CorpusEntity[] {
  const found: { id: string; tag: string; text: string; step: number }[] = [];
  let open: (typeof found)[number] | undefined;
  for (const fields of list) {
    const [step = "", sentence, position, word = ""] = fields;
    // The tag is the last column: a few lines carry an extra one before it.
    const [, tag, bi] = /^(.+)-([BI])$/.exec(fields.at(-1) ?? "") ?? [];
    if (tag === undefined) {
      open = undefined;
    } else if (bi === "I" && open?.tag === tag) {
      open.text += ` ${word}`;
    } else {
      open = { id: nodeId([step, sentence, position]), tag, text: word, step: Number(step) };
      found.push(open);
    }
  }
  return found;
}

/** One corpus recipe from its `.list` and `.flow` files. */
export function parseYamakata(
  source: { corpus: string; id: string; entry: IndexEntry | undefined },
  list: string,
  flow: string,
): CorpusRecipe {
  const words = new Map<number, string[]>();
  const tagged = rows(list);
  for (const fields of tagged) {
    const [step, , , word] = fields;
    if (step === undefined || word === undefined) throw new Error(`${source.id}: bad list line`);
    const number = Number(step);
    words.set(number, [...(words.get(number) ?? []), word]);
  }
  const steps: CorpusStep[] = [...words]
    .sort(([a], [b]) => a - b)
    .map(([number, text]) => ({ number, text: text.join(" ") }));
  const edges: CorpusEdge[] = rows(flow).map((fields) => ({
    from: nodeId(fields.slice(0, 3)),
    label: fields[3] ?? "",
    to: nodeId(fields.slice(4, 7)),
  }));
  return {
    corpus: source.corpus,
    id: source.id,
    url: source.entry?.url,
    title: readable(source.entry?.title ?? source.id),
    ingredients: [],
    steps,
    entities: mentions(tagged),
    edges,
  };
}

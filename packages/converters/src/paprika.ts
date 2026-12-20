// A Paprika `.paprikarecipes` archive (a zip of gzipped JSON, one recipe per entry) to L0: one bundle
// per recipe, built on the schema.org converter. Unparsed lines, the recipe's other facts as notes, and
// private-source provenance; photos and every field not listed here are dropped.
import type { Bundle } from "@honestonions/recipe-schema";
import { gunzipSync, strFromU8, unzipSync } from "fflate";
import type { SkippedRecipe } from "./recipesage.ts";
import { fromSchemaOrg, idStemOf, nameOf, withNotes } from "./schema-org.ts";
import { cleanText, textPieces } from "./text.ts";

/** What the import says it is, for the source's `via`. */
const VIA = "Paprika export";

const UNPARSED_NOTE = "Imported from a Paprika export; ingredient lines and steps are unparsed.";

/** The only archive entries that hold a recipe; anything else (a readme, say) is not read. */
const ENTRY = ".paprikarecipe";

/** The recipe's times, as notes in the source's own words, never parsed and never a step's time. */
const TIMES = [
  ["prep_time", "prepTime"],
  ["cook_time", "cookTime"],
  ["total_time", "totalTime"],
] as const;

/** A plain JSON object (not an array, not null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A field's text when the source wrote a non-blank string, else "". */
function textField(value: unknown): string {
  return typeof value === "string" ? cleanText(value) : "";
}

/** A field's non-blank lines, split at any line break and cleaned, else none. */
function linesOf(value: unknown): string[] {
  return typeof value === "string" ? textPieces(value) : [];
}

/** Entry-name order by UTF-16 code unit, the same on every host (the engines' own order is MPL and unimportable here). */
function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The recipe as the schema.org converter should see it: the fields L0 keeps, and nothing else. */
function forConversion(recipe: Record<string, unknown>): Record<string, unknown> {
  const name = nameOf(recipe.name);
  const publisher = textField(recipe.source);
  const url = textField(recipe.source_url);
  const recipeYield = textField(recipe.servings);
  return {
    "@type": "Recipe",
    ...(name === undefined ? {} : { name }),
    ...(publisher === "" ? {} : { publisher }),
    ...(url === "" ? {} : { url }),
    ...(recipeYield === "" ? {} : { recipeYield }),
    recipeIngredient: linesOf(recipe.ingredients),
    recipeInstructions: linesOf(recipe.directions).map((text) => ({ "@type": "HowToStep", text })),
  };
}

/** The recipe's other facts as notes, after the converter's own: its times, then its description, then its notes. */
function notesOf(recipe: Record<string, unknown>): string[] {
  const times = TIMES.flatMap(([field, label]) => {
    const value = textField(recipe[field]);
    return value === "" ? [] : [`${label}: ${value}`];
  });
  return [...times, ...linesOf(recipe.description), ...linesOf(recipe.notes)];
}

/** The first stem no recipe has used yet: the one given, else `-2`, `-3`, … after it. */
export function nextFree(taken: ReadonlySet<string>, stem: string): string {
  let candidate = stem;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${stem}-${n}`;
  return candidate;
}

/** The JSON one archive entry holds: gzipped UTF-8. Throws when it holds none. */
function jsonOf(entry: Uint8Array): unknown {
  return JSON.parse(strFromU8(gunzipSync(entry)));
}

/** The Paprika uid an entry states: a non-blank string, else `undefined`. */
function uidOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** One L0 bundle per recipe in a Paprika `.paprikarecipes` archive, plus the entries it couldn't convert. */
export function fromPaprika(
  bytes: Uint8Array,
  source: {
    readonly retrieved: string;
    /** Id stems an entry must not take, because the household already holds one. */
    readonly takenStems?: Iterable<string>;
    /** Paprika uids the household already holds; an entry with one is counted and left out. */
    readonly skipUids?: Iterable<string>;
  },
): { bundles: Bundle[]; uids: (string | undefined)[]; skipped: SkippedRecipe[]; duplicates: number } {
  const archive = unzipSync(bytes);
  const entries = Object.entries(archive)
    .filter(([name]) => name.endsWith(ENTRY))
    .sort(([a], [b]) => byCodeUnits(a, b))
    .map(([, entry]) => entry);
  if (entries.length === 0) throw new Error("no Paprika recipe found");
  const bundles: Bundle[] = [];
  const uids: (string | undefined)[] = [];
  const skipped: SkippedRecipe[] = [];
  const taken = new Set<string>(source.takenStems ?? []);
  const skip = new Set<string>(source.skipUids ?? []);
  let duplicates = 0;
  for (const [index, entry] of entries.entries()) {
    let name: string | undefined;
    try {
      const held = jsonOf(entry);
      if (!isRecord(held)) throw new Error("entry holds no recipe object");
      name = nameOf(held.name);
      const uid = uidOf(held.uid);
      if (uid !== undefined && skip.has(uid)) {
        duplicates += 1;
        continue;
      }
      const stem = nextFree(taken, idStemOf(name));
      const bundle = fromSchemaOrg(forConversion(held), {
        retrieved: source.retrieved,
        via: VIA,
        note: UNPARSED_NOTE,
        slug: stem,
      });
      taken.add(stem);
      bundles.push(withNotes(bundle, notesOf(held)));
      uids.push(uid);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      skipped.push({ index, ...(name === undefined ? {} : { name }), reason });
    }
  }
  return { bundles, uids, skipped, duplicates };
}

// A Paprika `.paprikarecipes` archive (a zip of gzipped JSON, one recipe per entry) to L0: one bundle
// per recipe, built on the schema.org converter. Unparsed lines, the recipe's other facts as notes, and
// private-source provenance; photos and every field not listed here are dropped.
import type { Bundle } from "@honestonions/recipe-schema";
import { Gunzip, strFromU8, unzipSync } from "fflate";
import { isRecord, textField } from "./record.ts";
import type { SkippedRecipe } from "./recipesage.ts";
import { fromSchemaOrg, idStemOf, nameOf, withNotes } from "./schema-org.ts";
import { textPieces } from "./text.ts";

/** What the import says it is, for the source's `via`. */
const VIA = "Paprika export";

/** An archive whose decompressed contents would exceed the import's size limits. */
export class ArchiveTooLargeError extends Error {
  constructor() {
    super("Paprika archive exceeds the size limit");
  }
}

/** Default limits: one entry's gunzipped bytes, and the total of the recipe entries' unzipped and gunzipped bytes. */
const DEFAULT_LIMITS = { entryBytes: 16 * 1_048_576, totalBytes: 96 * 1_048_576 };

/** Compressed bytes fed to the streaming gunzip at once, so a small bomb can't allocate its whole output. */
const GUNZIP_CHUNK_BYTES = 1024;

const UNPARSED_NOTE = "Imported from a Paprika export; ingredient lines and steps are unparsed.";

/** The only archive entries that hold a recipe; anything else (a readme, say) is not read. */
const ENTRY = ".paprikarecipe";

/** The recipe's times, as notes in the source's own words, never parsed and never a step's time. */
const TIMES = [
  ["prep_time", "prepTime"],
  ["cook_time", "cookTime"],
  ["total_time", "totalTime"],
] as const;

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
export function nextFree(taken: Pick<ReadonlySet<string>, "has">, stem: string): string {
  let candidate = stem;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${stem}-${n}`;
  return candidate;
}

/** The bytes one gzipped entry decompresses to, throwing `ArchiveTooLargeError` past `maxBytes`. */
function gunzipLimited(entry: Uint8Array, maxBytes: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const stream = new Gunzip((chunk) => {
    size += chunk.length;
    if (size > maxBytes) throw new ArchiveTooLargeError();
    chunks.push(chunk);
  });
  if (entry.length === 0) stream.push(entry, true);
  for (let offset = 0; offset < entry.length; offset += GUNZIP_CHUNK_BYTES) {
    const end = Math.min(offset + GUNZIP_CHUNK_BYTES, entry.length);
    stream.push(entry.subarray(offset, end), end === entry.length);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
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
    /** Stems from earlier attempts at this import, reserved for replay with the same uid (null for none). */
    readonly savedUids?: ReadonlyMap<string, string | null>;
    /** Paprika uids the household already holds; an entry with one is counted and left out. */
    readonly skipUids?: Iterable<string>;
    /** Size limits for the archive's recipe entries; defaults to 16 MiB per gunzipped entry and 96 MiB total. */
    readonly limits?: { readonly entryBytes: number; readonly totalBytes: number };
  },
): { bundles: Bundle[]; uids: (string | undefined)[]; skipped: SkippedRecipe[]; duplicates: number } {
  const limits = source.limits ?? DEFAULT_LIMITS;
  let declaredTotal = 0;
  const archive = unzipSync(bytes, {
    filter: ({ name, size, originalSize }) => {
      if (!name.endsWith(ENTRY)) return false;
      // fflate copies a stored entry by its `size`, whatever `originalSize` claims.
      declaredTotal += Math.max(size, originalSize);
      if (declaredTotal > limits.totalBytes) throw new ArchiveTooLargeError();
      return true;
    },
  });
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
  let gunzippedTotal = 0;
  for (const [index, entry] of entries.entries()) {
    let name: string | undefined;
    try {
      const decoded = gunzipLimited(entry, Math.min(limits.entryBytes, limits.totalBytes - gunzippedTotal));
      gunzippedTotal += decoded.length;
      const held: unknown = JSON.parse(strFromU8(decoded));
      if (!isRecord(held)) throw new Error("entry holds no recipe object");
      name = nameOf(held.name);
      const uid = uidOf(held.uid);
      if (uid !== undefined && skip.has(uid)) {
        duplicates += 1;
        continue;
      }
      const occupied = (candidate: string) => {
        const saved = source.savedUids?.get(candidate);
        return taken.has(candidate) || (saved !== undefined && saved !== (uid ?? null));
      };
      const stem = nextFree({ has: occupied }, idStemOf(name));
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
      if (error instanceof ArchiveTooLargeError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      skipped.push({ index, ...(name === undefined ? {} : { name }), reason });
    }
  }
  return { bundles, uids, skipped, duplicates };
}

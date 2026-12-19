// A schema.org Recipe (ADR-006: JSON-LD first) to an L0 bundle: unparsed ingredient lines, a chain of
// generic steps, and private-source provenance. Template-only: the caller names the source and its date.
import {
  DRAFT_FORMAT,
  formatQuantity,
  rat,
  type Bundle,
  type Implementation,
  type OpNode,
  type Rational,
} from "@honestonions/recipe-schema";
import { isoDurationToQuantity } from "./duration.ts";
import { cleanText, slugOf, textPieces } from "./text.ts";

/** Where and when the page was read; the converter never reads a clock or a file. */
export interface SchemaOrgSource {
  readonly retrieved: string;
  readonly url?: string;
  /** What the import says it is, in the source's `via`; schema.org JSON-LD by default. */
  readonly via?: string;
  /** The implementation's unparsed-provenance note; the schema.org one by default. */
  readonly note?: string;
  /** The id stem of the product, implementation, and source; the slug of the name by default. */
  readonly slug?: string;
}

/** The name an import gets when it states none, and with it the id stem `untitled-recipe`. */
const UNTITLED = "Untitled recipe";

/** What the import says it is, for the implementation's provenance note. */
const VIA = "schema.org JSON-LD";

const UNPARSED_NOTE = "Imported from schema.org JSON-LD; ingredient lines and steps are unparsed.";

/** The Recipe's times, in this order; each is a note, never a step's time. */
const TIME_FIELDS = ["prepTime", "cookTime", "totalTime"] as const;

/** A plain JSON object (not an array, not null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A `@type` as a list, whether the source wrote one name or several. */
function typeList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** Every Recipe in the document, its arrays, its `@graph`, or a wrapper property, in document order. */
export function findRecipes(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap((item) => findRecipes(item));
  if (!isRecord(value)) return [];
  if (typeList(value["@type"]).includes("Recipe")) return [value];
  return Object.values(value).flatMap((item) => findRecipes(item));
}

/** The first Recipe in the document, its arrays, or its `@graph`. */
function findRecipe(value: unknown): Record<string, unknown> | undefined {
  return findRecipes(value)[0];
}

/** A name from a string, an object's `name`, or the first named item of an array. */
export function nameOf(value: unknown): string | undefined {
  if (typeof value === "string") {
    const name = cleanText(value);
    return name === "" ? undefined : name;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const name = nameOf(item);
      if (name !== undefined) return name;
    }
    return undefined;
  }
  return isRecord(value) ? nameOf(value.name) : undefined;
}

/** The id stem a recipe of this name gets: the slug of the name, or of "Untitled recipe" when it has none. */
export function idStemOf(name: string | undefined): string {
  return slugOf(name ?? UNTITLED);
}

/** The unparsed ingredient lines: the string items, cleaned, without empty ones. */
function ingredientLines(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => (typeof item === "string" ? [cleanText(item)] : [])).filter((line) => line !== "");
}

/** The step texts in order: strings, HowToStep (text, else name), and HowToSection (its items, nested). */
function instructionTexts(value: unknown): string[] {
  if (typeof value === "string") return textPieces(value);
  if (Array.isArray(value)) return value.flatMap((item) => instructionTexts(item));
  if (!isRecord(value)) return [];
  const types = typeList(value["@type"]);
  if (types.includes("HowToStep")) {
    if (typeof value.text === "string") return textPieces(value.text);
    return typeof value.name === "string" ? textPieces(value.name) : [];
  }
  return types.includes("HowToSection") ? instructionTexts(value.itemListElement) : [];
}

/** A serving count the source states plainly ("4", "4 servings", "Serves 4"); never a guess from "9 biscuits". */
function servingCount(value: unknown): Rational | undefined {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? cleanText(value) : "";
  const match = /^(?:serves\s+)?(\d+)(?:\s*(?:servings?|portions?))?$/i.exec(text);
  const digits = match?.[1];
  if (digits === undefined) return undefined;
  const count = rat(BigInt(digits));
  return count.n > 0n ? count : undefined;
}

/** The output port: the serving count when the source states one, else the made Product with no quantity. */
function producesOf(value: unknown, product: string): Implementation["produces"] {
  for (const candidate of Array.isArray(value) ? value : [value]) {
    const count = servingCount(candidate);
    if (count !== undefined) {
      const qty = formatQuantity({ terms: [{ approx: false, lo: count, unit: "{serving}" }] });
      return [{ port: "out", product, qty }];
    }
  }
  return [{ port: "out", product }];
}

/** `recipeYield` as the notes show it when it isn't a serving count: the source's own words. */
function yieldNote(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const shown = (Array.isArray(value) ? value : [value])
    .flatMap((item) => (typeof item === "string" ? [cleanText(item)] : typeof item === "number" ? [String(item)] : []))
    .filter((item) => item !== "")
    .join(", ");
  return shown === "" ? undefined : `recipeYield: ${shown}`;
}

/** The recipe's own facts that L0 keeps: its stated times (parsed) and any yield it can't state as servings. */
function notesOf(recipe: Record<string, unknown>, hasServingCount: boolean): string[] {
  const notes: string[] = [];
  for (const field of TIME_FIELDS) {
    const value = recipe[field];
    const qty = typeof value === "string" ? isoDurationToQuantity(cleanText(value)) : undefined;
    if (qty !== undefined) notes.push(`${field}: ${qty}`);
  }
  const yieldLine = hasServingCount ? undefined : yieldNote(recipe.recipeYield);
  if (yieldLine !== undefined) notes.push(yieldLine);
  return notes;
}

/** The provenance source for this import, named for the recipe. */
function sourceOf(
  recipe: Record<string, unknown>,
  source: SchemaOrgSource,
  sourceId: string,
  title: string,
): Record<string, unknown> {
  const url = source.url ?? (typeof recipe.url === "string" ? cleanText(recipe.url) : undefined);
  const publisher = nameOf(recipe.publisher) ?? nameOf(recipe.author);
  const record: Record<string, unknown> = {
    id: sourceId,
    title,
    retrieved: source.retrieved,
    via: source.via ?? VIA,
    license_status: "private-source",
  };
  if (url !== undefined) record.url = url;
  if (publisher !== undefined) record.publisher = publisher;
  return record;
}

/** The bundle with extra notes after the converter's own, as an import's other facts are kept. */
export function withNotes(bundle: Bundle, notes: readonly string[]): Bundle {
  const [implementation, ...rest] = bundle.implementations;
  if (notes.length === 0 || implementation === undefined) return bundle;
  const merged = { ...implementation, notes: [...(implementation.notes ?? []), ...notes] };
  return { ...bundle, implementations: [merged, ...rest] };
}

/** A parsed schema.org JSON-LD document as a canonical L0 bundle, with private-source provenance. */
export function fromSchemaOrg(jsonld: unknown, source: SchemaOrgSource): Bundle {
  const recipe = findRecipe(jsonld);
  if (!recipe) throw new Error("no schema.org Recipe found");
  const recipeName = nameOf(recipe.name);
  const name = recipeName ?? UNTITLED;
  const slug = source.slug ?? idStemOf(recipeName);
  const rawIngredients = ingredientLines(recipe.recipeIngredient);
  if (rawIngredients.length === 0) throw new Error("recipe has no ingredients");
  const steps = instructionTexts(recipe.recipeInstructions);
  if (steps.length === 0) throw new Error("recipe has no instructions");
  const sourceId = `src-${slug}`;
  const products: Implementation["produces"] = producesOf(recipe.recipeYield, slug);
  const nodes: OpNode[] = steps.map((text, index) => ({
    id: `step-${index + 1}`,
    kind: "op",
    technique: "step",
    text,
    ...(index === 0 ? {} : { after: [`step-${index}`] }),
    provenance: { spans: [`${sourceId} step ${index + 1}`] },
  }));
  const notes = notesOf(recipe, products[0]?.qty !== undefined);
  const implementation: Implementation = {
    id: `${slug}-l0`,
    name,
    maturity: "L0",
    raw_ingredients: rawIngredients,
    produces: products,
    params: {},
    provenance: {
      status: "private-source",
      hadPrimarySource: [{ ref: sourceId }],
      note: source.note ?? UNPARSED_NOTE,
    },
    ...(notes.length === 0 ? {} : { notes }),
    nodes,
    outputs: { out: { from: `step-${steps.length}` } },
  };
  return {
    format: DRAFT_FORMAT,
    products: [{ id: slug, name }],
    sources: [sourceOf(recipe, source, sourceId, name)],
    implementations: [implementation],
  };
}

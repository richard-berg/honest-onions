// A RecipeSage JSON-LD export to L0: one bundle per Recipe it holds, built on the schema.org converter
// (ADR-014: interoperate through data only; never copy their code). The export is read for its recipes.
import type { Bundle } from "@honestonions/recipe-schema";
import { findRecipes, fromSchemaOrg, nameOf, type SchemaOrgSource } from "./schema-org.ts";
import { cleanText, textPieces } from "./text.ts";

/** A recipe the export holds that the schema.org converter refused, and why. */
export interface SkippedRecipe {
  readonly index: number; // position among the recipes found, in document order
  readonly name?: string; // the cleaned name, when it has one
  readonly reason: string; // the converter's error message
}

/** A plain JSON object (not an array, not null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A field's text when the source wrote a non-blank string, else "". */
function textField(value: unknown): string {
  return typeof value === "string" ? cleanText(value) : "";
}

/** Every comment's text (a string, or an object's `text`), split and cleaned, in order. */
function commentNotes(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => {
    if (typeof item === "string") return textPieces(item);
    return isRecord(item) && typeof item.text === "string" ? textPieces(item.text) : [];
  });
}

/** The recipe as the schema.org converter should see it: `creditText` stands in for a missing publisher. */
function forConversion(recipe: Record<string, unknown>, credit: string): Record<string, unknown> {
  if (credit === "" || nameOf(recipe.publisher) !== undefined || nameOf(recipe.author) !== undefined) return recipe;
  return { ...recipe, publisher: credit };
}

/** The bundle with the recipe's comments after the converter's own notes. */
function withCommentNotes(bundle: Bundle, notes: readonly string[]): Bundle {
  const [implementation, ...rest] = bundle.implementations;
  if (notes.length === 0 || implementation === undefined) return bundle;
  const merged = { ...implementation, notes: [...(implementation.notes ?? []), ...notes] };
  return { ...bundle, implementations: [merged, ...rest] };
}

/** One L0 bundle per Recipe in a RecipeSage JSON-LD export, plus the recipes it couldn't convert. */
export function fromRecipeSage(
  exported: unknown,
  source: { readonly retrieved: string },
): { bundles: Bundle[]; skipped: SkippedRecipe[] } {
  const recipes = findRecipes(exported);
  if (recipes.length === 0) throw new Error("no schema.org Recipe found");
  const bundles: Bundle[] = [];
  const skipped: SkippedRecipe[] = [];
  for (const [index, recipe] of recipes.entries()) {
    const name = nameOf(recipe.name);
    const basedOn = textField(recipe.isBasedOn);
    const convertedSource: SchemaOrgSource = basedOn === "" ? source : { ...source, url: basedOn };
    try {
      const bundle = fromSchemaOrg(forConversion(recipe, textField(recipe.creditText)), convertedSource);
      bundles.push(withCommentNotes(bundle, commentNotes(recipe.comment)));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      skipped.push({ index, ...(name === undefined ? {} : { name }), reason });
    }
  }
  return { bundles, skipped };
}

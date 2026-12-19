// Target: packages/converters/test/recipesage.test.ts
import { Bundle, canonicalProblems } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { fromRecipeSage, fromSchemaOrg } from "../src/index.ts";

const source = { retrieved: "2026-12-19" };

/** A synthetic export entry, with invented text: never put a real recipe's prose in a test. */
function entry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    "@context": "http://schema.org",
    "@type": "Recipe",
    name: "Cinnamon Toast",
    recipeIngredient: ["2 slices bread", "1 tablespoon butter"],
    recipeInstructions: [
      { "@type": "HowToStep", text: "Toast the bread." },
      { "@type": "HowToStep", text: "Spread on the butter." },
    ],
    ...over,
  };
}

function firstBundle(exported: unknown): Bundle {
  const { bundles, skipped } = fromRecipeSage(exported, source);
  expect(skipped).toEqual([]);
  const [bundle, ...rest] = bundles;
  expect(rest).toEqual([]);
  if (!bundle) throw new Error("no bundle");
  return bundle;
}

/** The bundle's one source; `sources` is optional in the schema. */
function sourceOf(bundle: Bundle) {
  const found = bundle.sources?.[0];
  if (!found) throw new Error("no source");
  return found;
}

const names = (bundles: readonly Bundle[]) => bundles.map((b) => b.implementations[0]?.name);

describe("fromRecipeSage", () => {
  const two = [entry(), entry({ name: "Plain Toast" })];

  test("makes one bundle per recipe, in order, from an array or a wrapper object", () => {
    expect(names(fromRecipeSage(two, source).bundles)).toEqual(["Cinnamon Toast", "Plain Toast"]);
    expect(names(fromRecipeSage({ recipes: two }, source).bundles)).toEqual(["Cinnamon Toast", "Plain Toast"]);
    expect(names(fromRecipeSage({ "@graph": two }, source).bundles)).toEqual(["Cinnamon Toast", "Plain Toast"]);
    expect(names(fromRecipeSage(entry(), source).bundles)).toEqual(["Cinnamon Toast"]);
  });

  test("builds on the schema.org converter", () => {
    expect(firstBundle([entry()])).toEqual(fromSchemaOrg(entry(), source));
  });

  test("makes valid, canonical bundles", () => {
    const bundle = firstBundle([
      entry({
        isBasedOn: "https://example.com/toast",
        creditText: "Example Kitchen",
        comment: [{ "@type": "Comment", name: "Author Notes", text: "Use day-old bread." }],
      }),
    ]);
    expect(Bundle.parse(bundle)).toEqual(bundle);
    expect(canonicalProblems(bundle)).toEqual([]);
  });

  test("records isBasedOn as the source url and creditText as the publisher", () => {
    const bundle = firstBundle([entry({ isBasedOn: "https://example.com/toast", creditText: "Example Kitchen" })]);
    expect(sourceOf(bundle)).toMatchObject({ url: "https://example.com/toast", publisher: "Example Kitchen" });
  });

  test("leaves url and publisher out when the fields are empty, and a stated publisher wins over creditText", () => {
    const empty = firstBundle([entry({ isBasedOn: "  ", creditText: "" })]);
    expect(sourceOf(empty)).not.toHaveProperty("url");
    expect(sourceOf(empty)).not.toHaveProperty("publisher");
    const both = firstBundle([entry({ publisher: { name: "Stated Press" }, creditText: "Example Kitchen" })]);
    expect(sourceOf(both)).toMatchObject({ publisher: "Stated Press" });
  });

  test("keeps each comment's text as notes, after the time notes, one per line", () => {
    const bundle = firstBundle([
      entry({
        prepTime: "PT5M",
        comment: [
          { "@type": "Comment", name: "Author Notes", text: "Use day-old bread.<br>Salted butter &amp; more." },
          { "@type": "Comment", name: "Author Notes", text: "  " },
          "Doubles well.",
        ],
      }),
    ]);
    expect(bundle.implementations[0]?.notes).toEqual([
      "prepTime: 5 min",
      "Use day-old bread.",
      "Salted butter & more.",
      "Doubles well.",
    ]);
  });

  test("adds no notes when there is nothing to keep", () => {
    expect(firstBundle([entry({ comment: [] })]).implementations[0]).not.toHaveProperty("notes");
  });

  test("skips and reports a recipe it can't convert, and keeps the rest", () => {
    const result = fromRecipeSage(
      [entry({ name: "No Steps", recipeInstructions: [] }), entry(), entry({ name: undefined, recipeIngredient: [] })],
      source,
    );
    expect(names(result.bundles)).toEqual(["Cinnamon Toast"]);
    expect(result.skipped).toEqual([
      { index: 0, name: "No Steps", reason: "recipe has no instructions" },
      { index: 2, reason: "recipe has no ingredients" },
    ]);
  });

  test("refuses a document with no recipe in it", () => {
    expect(() => fromRecipeSage({ recipes: [] }, source)).toThrow("no schema.org Recipe found");
    expect(() => fromRecipeSage("not an export", source)).toThrow("no schema.org Recipe found");
  });
});

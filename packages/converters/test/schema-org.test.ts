// Target: packages/converters/test/schema-org.test.ts
import { Bundle, canonicalProblems, privateProductId } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { fromSchemaOrg, isoDurationToQuantity } from "../src/index.ts";

const source = { retrieved: "2026-12-19", url: "https://example.com/toast" };

/** Invented text: never put a real site's prose in a test. */
function recipe(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: "Cinnamon Toast",
    recipeIngredient: ["2 slices bread", "1 tablespoon butter", "1 teaspoon cinnamon sugar"],
    recipeInstructions: ["Toast the bread.", "Spread on the butter.", "Sprinkle the sugar."],
    ...over,
  };
}

function only(bundle: Bundle) {
  const [impl, ...rest] = bundle.implementations;
  expect(rest).toEqual([]);
  if (!impl) throw new Error("no implementation");
  return impl;
}

const texts = (instructions: unknown) =>
  only(fromSchemaOrg(recipe({ recipeInstructions: instructions }), source)).nodes.map((n) =>
    n.kind === "op" ? n.text : n.kind,
  );

describe("fromSchemaOrg", () => {
  test("keeps reference ID syntax out of imported slugs", () => {
    const bundle = Bundle.parse(fromSchemaOrg(recipe({ name: "p-7q3k5rh2nu9" }), source));
    expect(bundle.products?.[0]?.slug).toBe("recipe-p-7q3k5rh2nu9");
    expect(() => fromSchemaOrg(recipe(), { ...source, slug: "p-7q3k5rh2nu9" })).toThrow(/reserved/);
  });

  test("makes a valid, canonical L0 bundle: unparsed lines, a chain of steps, and provenance", () => {
    const bundle = fromSchemaOrg(recipe(), source);
    expect(Bundle.parse(bundle)).toEqual(bundle);
    expect(canonicalProblems(bundle)).toEqual([]);
    expect(bundle.format).toBe("recipe-graph/2.0");
    expect(bundle.products).toEqual([
      { id: privateProductId("cinnamon-toast"), slug: "cinnamon-toast", name: "Cinnamon Toast" },
    ]);
    expect(bundle.sources).toEqual([
      {
        id: "src-cinnamon-toast",
        title: "Cinnamon Toast",
        url: "https://example.com/toast",
        retrieved: "2026-12-19",
        via: "schema.org JSON-LD",
        license_status: "private-source",
      },
    ]);
    expect(only(bundle)).toEqual({
      id: "cinnamon-toast-l0",
      name: "Cinnamon Toast",
      maturity: "L0",
      raw_ingredients: ["2 slices bread", "1 tablespoon butter", "1 teaspoon cinnamon sugar"],
      produces: [{ port: "out", product: privateProductId("cinnamon-toast") }],
      params: {},
      provenance: {
        status: "private-source",
        hadPrimarySource: [{ ref: "src-cinnamon-toast" }],
        note: "Imported from schema.org JSON-LD; ingredient lines and steps are unparsed.",
      },
      nodes: [
        {
          id: "step-1",
          kind: "op",
          technique: "t-fqp67cexthu",
          text: "Toast the bread.",
          provenance: { spans: ["src-cinnamon-toast step 1"] },
        },
        {
          id: "step-2",
          kind: "op",
          technique: "t-fqp67cexthu",
          after: ["step-1"],
          text: "Spread on the butter.",
          provenance: { spans: ["src-cinnamon-toast step 2"] },
        },
        {
          id: "step-3",
          kind: "op",
          technique: "t-fqp67cexthu",
          after: ["step-2"],
          text: "Sprinkle the sugar.",
          provenance: { spans: ["src-cinnamon-toast step 3"] },
        },
      ],
      outputs: { out: { from: "step-3" } },
    });
  });

  test("finds the Recipe in an array, in @graph, and with a list of types", () => {
    const page = { "@type": "WebPage", name: "A page" };
    for (const doc of [
      [page, recipe()],
      { "@context": "https://schema.org", "@graph": [page, recipe()] },
      recipe({ "@type": ["Recipe", "NewsArticle"] }),
    ]) {
      expect(only(fromSchemaOrg(doc, source)).id).toBe("cinnamon-toast-l0");
    }
  });

  test("takes the publisher, else the author, and the recipe's url when the caller gives none", () => {
    const published = fromSchemaOrg(
      recipe({ publisher: { name: "Example Kitchen" }, author: { name: "A. Cook" }, url: "https://example.com/own" }),
      { retrieved: "2026-12-19" },
    );
    expect(published.sources?.[0]).toMatchObject({ publisher: "Example Kitchen", url: "https://example.com/own" });
    const authored = fromSchemaOrg(recipe({ author: [{ name: "A. Cook" }] }), { retrieved: "2026-12-19" });
    expect(authored.sources?.[0]).toMatchObject({ publisher: "A. Cook" });
    expect(authored.sources?.[0]).not.toHaveProperty("url");
    expect(canonicalProblems(authored)).toEqual([]);
  });

  test("reads HowToStep, HowToSection, and nested sections in order", () => {
    expect(
      texts([
        { "@type": "HowToStep", text: "Mix." },
        {
          "@type": "HowToSection",
          name: "Topping",
          itemListElement: [
            { "@type": "HowToStep", name: "Melt." },
            { "@type": "HowToSection", itemListElement: { "@type": "HowToStep", text: "Stir." } },
          ],
        },
        "Serve.",
      ]),
    ).toEqual(["Mix.", "Melt.", "Stir.", "Serve."]);
  });

  test("splits one instruction string at newlines and HTML breaks, and drops empty lines", () => {
    expect(texts("Mix.\n\nRest.\r\nBake.")).toEqual(["Mix.", "Rest.", "Bake."]);
    expect(texts("<ol><li>Mix.</li><li>Rest.</li></ol><p>Bake.<br/>Cool.</p>")).toEqual([
      "Mix.",
      "Rest.",
      "Bake.",
      "Cool.",
    ]);
  });

  test("strips tags, decodes entities, collapses spaces, and normalizes to NFC", () => {
    const bundle = fromSchemaOrg(
      recipe({
        name: "Cre\u0300me &amp; Toast",
        recipeIngredient: ["<b>1&nbsp;cup</b>   cream", "  ", 7, "salt &#38; pepper &#x26; more"],
        recipeInstructions: ["Heat  to &lt;5 minutes &quot;gently&quot; &#39;now&#39;."],
      }),
      source,
    );
    const impl = only(bundle);
    expect(impl.name).toBe("Cr\u00e8me & Toast");
    expect(impl.id).toBe("creme-toast-l0");
    expect(impl.raw_ingredients).toEqual(["1 cup cream", "salt & pepper & more"]);
    expect(impl.nodes.map((n) => (n.kind === "op" ? n.text : n.kind))).toEqual([
      "Heat to <5 minutes \"gently\" 'now'.",
    ]);
    expect(canonicalProblems(bundle)).toEqual([]);
  });

  test("leaves a numeric entity that names no character as written", () => {
    expect(texts(["Odd &#99999999; &#xD800; entity."])).toEqual(["Odd &#99999999; &#xD800; entity."]);
  });

  test("a name with no usable letters still gives valid ids", () => {
    const bundle = fromSchemaOrg(recipe({ name: "\u9903\u5b50" }), source);
    expect(only(bundle).id).toBe("recipe-l0");
    expect(Bundle.safeParse(bundle).success).toBe(true);
  });

  test("a recipe with no name is called Untitled recipe", () => {
    expect(only(fromSchemaOrg(recipe({ name: undefined }), source)).name).toBe("Untitled recipe");
  });

  test.each([
    [4, "4 {serving}"],
    ["4", "4 {serving}"],
    ["4 servings", "4 {serving}"],
    ["Serves 4", "4 {serving}"],
    [["4", "4 servings"], "4 {serving}"],
    [["one loaf", "8 portions"], "8 {serving}"],
  ])("recipeYield %j is %s", (recipeYield, qty) => {
    const bundle = fromSchemaOrg(recipe({ recipeYield }), source);
    expect(only(bundle).produces).toEqual([{ port: "out", product: privateProductId("cinnamon-toast"), qty }]);
    expect(only(bundle)).not.toHaveProperty("notes");
    expect(Bundle.safeParse(bundle).success).toBe(true);
  });

  test.each(["one loaf", "9 biscuits", "4-6 servings", "0"])(
    "recipeYield %j isn't guessed: it stays in the notes",
    (recipeYield) => {
      const impl = only(fromSchemaOrg(recipe({ recipeYield }), source));
      expect(impl.produces).toEqual([{ port: "out", product: privateProductId("cinnamon-toast") }]);
      expect(impl.notes).toEqual([`recipeYield: ${recipeYield}`]);
    },
  );

  test("keeps the recipe's ISO 8601 times as notes, in prep, cook, total order", () => {
    const impl = only(fromSchemaOrg(recipe({ totalTime: "PT1H30M", prepTime: "PT10M", cookTime: "soon" }), source));
    expect(impl.notes).toEqual(["prepTime: 10 min", "totalTime: 1 h + 30 min"]);
  });

  test.each([undefined, null, "Recipe", 3, [], { "@type": "Article" }, { "@graph": "x" }])(
    "refuses %j: no Recipe",
    (doc) => {
      expect(() => fromSchemaOrg(doc, source)).toThrow("no schema.org Recipe found");
    },
  );

  test("refuses a Recipe without ingredients or without instructions", () => {
    expect(() => fromSchemaOrg(recipe({ recipeIngredient: [" "] }), source)).toThrow("recipe has no ingredients");
    expect(() => fromSchemaOrg(recipe({ recipeInstructions: undefined }), source)).toThrow(
      "recipe has no instructions",
    );
  });
});

describe("isoDurationToQuantity", () => {
  test.each([
    ["PT30M", "30 min"],
    ["PT90M", "90 min"],
    ["PT1H30M", "1 h + 30 min"],
    ["P1DT2H", "1 d + 2 h"],
    ["P1W", "7 d"],
    ["PT1.5H", "3/2 h"],
    ["PT45S", "45 s"],
    ["PT0H20M", "20 min"],
  ])("%s is %s", (iso, qty) => {
    expect(isoDurationToQuantity(iso)).toBe(qty);
  });

  test.each(["", "P", "PT", "PT0M", "P1M", "P1Y", "30 min", "PT-5M", "PT1H30"])("%j is undefined", (iso) => {
    expect(isoDurationToQuantity(iso)).toBeUndefined();
  });
});

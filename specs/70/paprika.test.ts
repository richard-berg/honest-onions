// Target: packages/converters/test/paprika.test.ts
import { Bundle, canonicalProblems } from "@honestonions/recipe-schema";
import { gzipSync, strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { fromPaprika } from "../src/index.ts";

const source = { retrieved: "2026-12-19" };

/** A synthetic Paprika recipe, with invented text: never put a real recipe's prose in a test. */
function recipe(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    uid: "00000000-0000-0000-0000-000000000001",
    name: "Cinnamon Toast",
    ingredients: "2 slices bread\n1 tablespoon butter",
    directions: "Toast the bread.\n\nSpread on the butter.",
    notes: "",
    description: "",
    source: "",
    source_url: "",
    servings: "",
    prep_time: "",
    cook_time: "",
    total_time: "",
    ...over,
  };
}

const packed = (value: unknown) => gzipSync(strToU8(JSON.stringify(value)));

/** A `.paprikarecipes` archive: one gzipped JSON entry per recipe, named in order. */
function archive(...recipes: unknown[]): Uint8Array {
  return zipSync(Object.fromEntries(recipes.map((r, i) => [`${String(i).padStart(3, "0")}.paprikarecipe`, packed(r)])));
}

function firstBundle(over: Record<string, unknown> = {}): Bundle {
  const { bundles, skipped } = fromPaprika(archive(recipe(over)), source);
  expect(skipped).toEqual([]);
  const [bundle, ...rest] = bundles;
  expect(rest).toEqual([]);
  if (!bundle) throw new Error("no bundle");
  return bundle;
}

function implOf(bundle: Bundle) {
  const found = bundle.implementations[0];
  if (!found) throw new Error("no implementation");
  return found;
}

describe("fromPaprika", () => {
  test("makes a valid, canonical L0 bundle with private-source provenance", () => {
    const bundle = firstBundle({ source: "Example Kitchen", source_url: "https://example.com/toast" });
    expect(Bundle.parse(bundle)).toEqual(bundle);
    expect(canonicalProblems(bundle)).toEqual([]);
    expect(implOf(bundle)).toMatchObject({
      id: "cinnamon-toast-l0",
      name: "Cinnamon Toast",
      maturity: "L0",
      raw_ingredients: ["2 slices bread", "1 tablespoon butter"],
      provenance: {
        status: "private-source",
        note: "Imported from a Paprika export; ingredient lines and steps are unparsed.",
      },
    });
    expect(bundle.sources?.[0]).toMatchObject({
      id: "src-cinnamon-toast",
      title: "Cinnamon Toast",
      retrieved: "2026-12-19",
      via: "Paprika export",
      license_status: "private-source",
      publisher: "Example Kitchen",
      url: "https://example.com/toast",
    });
  });

  test("makes one step per non-blank line of the directions, in a chain", () => {
    const nodes = implOf(firstBundle()).nodes;
    expect(nodes).toMatchObject([
      { id: "step-1", kind: "op", text: "Toast the bread." },
      { id: "step-2", kind: "op", text: "Spread on the butter.", after: ["step-1"] },
    ]);
  });

  test("splits ingredient lines at any line break and drops blank ones", () => {
    const impl = implOf(
      firstBundle({ ingredients: "For the toast:\r\n\r\n2 slices bread\r\n  \n1 tablespoon butter\n" }),
    );
    expect(impl.raw_ingredients).toEqual(["For the toast:", "2 slices bread", "1 tablespoon butter"]);
  });

  test("leaves url and publisher out when the fields are blank", () => {
    const [found] = firstBundle({ source: "  ", source_url: "" }).sources ?? [];
    expect(found).toBeDefined();
    expect(found).not.toHaveProperty("url");
    expect(found).not.toHaveProperty("publisher");
  });

  test("states a plain serving count on the output, and notes any other yield", () => {
    expect(implOf(firstBundle({ servings: "Serves 4" })).produces).toEqual([
      { port: "out", product: "cinnamon-toast", qty: "4 {serving}" },
    ]);
    const other = implOf(firstBundle({ servings: "9 biscuits" }));
    expect(other.produces).toEqual([{ port: "out", product: "cinnamon-toast" }]);
    expect(other.notes).toEqual(["recipeYield: 9 biscuits"]);
  });

  test("keeps times in the source's words, then the description, then the notes", () => {
    const impl = implOf(
      firstBundle({
        servings: "9 biscuits",
        total_time: "about an hour",
        prep_time: "15 mins",
        cook_time: "PT20M",
        description: "A small breakfast.",
        notes: "Use day-old bread.\n\nSalted butter is fine.",
      }),
    );
    expect(impl.notes).toEqual([
      "recipeYield: 9 biscuits",
      "prepTime: 15 mins",
      "cookTime: PT20M",
      "totalTime: about an hour",
      "A small breakfast.",
      "Use day-old bread.",
      "Salted butter is fine.",
    ]);
  });

  test("never keeps photos", () => {
    const bundle = firstBundle({ photo_data: "aGVsbG8=", photo: "toast.jpg", image_url: "https://example.com/t.jpg" });
    expect(JSON.stringify(bundle)).not.toMatch(/aGVsbG8=|toast\.jpg|t\.jpg/);
  });

  test("orders bundles by entry name, whatever order the archive holds them in", () => {
    const bytes = zipSync({
      "b.paprikarecipe": packed(recipe({ name: "Second" })),
      "a.paprikarecipe": packed(recipe({ name: "First" })),
      "readme.txt": strToU8("not a recipe"),
    });
    const { bundles, skipped } = fromPaprika(bytes, source);
    expect(bundles.map((b) => b.implementations[0]?.name)).toEqual(["First", "Second"]);
    expect(skipped).toEqual([]);
  });

  test("gives recipes that share a name distinct ids", () => {
    const { bundles } = fromPaprika(archive(recipe(), recipe(), recipe({ name: "Cinnamon Toast 2" })), source);
    expect(bundles.map((b) => b.implementations[0]?.id)).toEqual([
      "cinnamon-toast-l0",
      "cinnamon-toast-2-l0",
      "cinnamon-toast-2-2-l0",
    ]);
    expect(bundles.map((b) => b.products?.[0]?.id)).toEqual([
      "cinnamon-toast",
      "cinnamon-toast-2",
      "cinnamon-toast-2-2",
    ]);
    expect(bundles.map((b) => b.sources?.[0]?.id)).toEqual([
      "src-cinnamon-toast",
      "src-cinnamon-toast-2",
      "src-cinnamon-toast-2-2",
    ]);
    expect(bundles[1]?.implementations[0]?.name).toBe("Cinnamon Toast");
    expect(bundles[1]?.implementations[0]?.produces[0]?.product).toBe("cinnamon-toast-2");
    expect(bundles[1]?.implementations[0]?.provenance?.hadPrimarySource).toEqual([{ ref: "src-cinnamon-toast-2" }]);
    for (const bundle of bundles) expect(Bundle.parse(bundle)).toEqual(bundle);
  });

  test("skips a recipe it can't read and converts the rest", () => {
    const bytes = zipSync({
      "a.paprikarecipe": strToU8("not gzip"),
      "b.paprikarecipe": gzipSync(strToU8("not json")),
      "c.paprikarecipe": packed([1, 2]),
      "d.paprikarecipe": packed(recipe({ name: "Empty", ingredients: "" })),
      "e.paprikarecipe": packed(recipe()),
    });
    const { bundles, skipped } = fromPaprika(bytes, source);
    expect(bundles.map((b) => b.implementations[0]?.name)).toEqual(["Cinnamon Toast"]);
    expect(skipped.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(skipped[3]).toEqual({ index: 3, name: "Empty", reason: "recipe has no ingredients" });
    for (const entry of skipped) expect(entry.reason).not.toBe("");
  });

  test("throws when the bytes hold no Paprika recipe", () => {
    expect(() => fromPaprika(zipSync({ "readme.txt": strToU8("hello") }), source)).toThrow("no Paprika recipe found");
    expect(() => fromPaprika(strToU8("not a zip"), source)).toThrow();
  });
});

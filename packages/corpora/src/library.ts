// The operator's own recipes, and the public pages they came from, in the corpus shape. Recipe text stays
// on this machine (ADR-016).
import {
  fromPaprika,
  fromSchemaOrg,
  idStemOf,
  jsonLdBlocks,
  nameOf,
  findRecipes,
  nextFree,
} from "@honestonions/converters";
import type { CorpusRecipe } from "./corpus.ts";

type Bundle = ReturnType<typeof fromSchemaOrg>;

/** The converted recipe as a corpus recipe: its unparsed lines and step texts, with no annotations. */
function corpusRecipeOf(corpus: string, bundle: Bundle): CorpusRecipe {
  const [implementation] = bundle.implementations;
  if (implementation === undefined) throw new Error("a bundle with no implementation");
  const url = bundle.sources?.[0]?.["url"];
  return {
    corpus,
    id: implementation.id.replace(/-l0$/, ""),
    title: implementation.name ?? implementation.id,
    url: typeof url === "string" ? url : undefined,
    ingredients: implementation.raw_ingredients ?? [],
    steps: implementation.nodes
      .flatMap((node) => (node.kind === "op" ? [node.text] : []))
      .map((text, index) => ({ number: index + 1, text })),
    entities: [],
    edges: [],
  };
}

/** The recipes of a Paprika export, and how many of its entries have no lines or steps to read. */
export function paprikaCorpus(bytes: Uint8Array, retrieved: string): { recipes: CorpusRecipe[]; skipped: number } {
  const { bundles, skipped } = fromPaprika(bytes, { retrieved });
  return { recipes: bundles.map((bundle) => corpusRecipeOf("paprika", bundle)), skipped: skipped.length };
}

/** The recipe each page states in its JSON-LD; pages with none, or with an unusable one, are counted out. */
export function webCorpus(
  pages: readonly { readonly url: string; readonly html: string }[],
  retrieved: string,
): { recipes: CorpusRecipe[]; skipped: number } {
  const recipes: CorpusRecipe[] = [];
  const taken = new Set<string>();
  let skipped = 0;
  for (const { url, html } of pages) {
    const blocks = jsonLdBlocks(html);
    const [found] = findRecipes(blocks);
    if (found === undefined) {
      skipped += 1;
      continue;
    }
    const slug = nextFree(taken, idStemOf(nameOf(found["name"])));
    try {
      recipes.push(corpusRecipeOf("web", fromSchemaOrg(blocks, { retrieved, url, slug })));
      taken.add(slug);
    } catch {
      skipped += 1;
    }
  }
  return { recipes, skipped };
}

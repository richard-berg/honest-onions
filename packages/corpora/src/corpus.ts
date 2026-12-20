/** One step of a corpus recipe, as plain text. */
export interface CorpusStep {
  readonly number: number;
  readonly text: string;
}

/** A tagged mention in a step (an r-NE entity): `tag` is the corpus's, without its B/I suffix ("F", "Ac"). */
export interface CorpusEntity {
  /** What `CorpusEdge` ends name. */
  readonly id: string;
  readonly tag: string;
  readonly text: string;
  readonly step: number;
}

/** An annotated dependency between two words, where a corpus has a gold flow graph. */
export interface CorpusEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
}

/** The one shape every corpus loader produces. */
export interface CorpusRecipe {
  readonly corpus: string;
  readonly id: string;
  readonly title: string;
  readonly url: string | undefined;
  readonly ingredients: readonly string[];
  readonly steps: readonly CorpusStep[];
  readonly entities: readonly CorpusEntity[];
  readonly edges: readonly CorpusEdge[];
}

/** Counts for one corpus. */
export interface CorpusStats {
  readonly corpus: string;
  readonly recipes: number;
  readonly ingredientLines: number;
  readonly steps: number;
  readonly recipesWithTimes: number;
  readonly recipesWithTemperatures: number;
}

const TIME =
  /\b(\d+|an?|half an|few)\s*(-\s*\d+\s*)?(seconds?|secs?|minutes?|mins?|hours?|hrs?|overnight)\b|\bovernight\b/i;
const TEMPERATURE = /\d\s*(°\s*[CF]?|º\s*[CF]?|[CF]\b|degrees)|\bgas\s+(mark\s+)?\d/i;

/** Stats for each corpus present, ordered by corpus name. */
export function corpusStats(recipes: readonly CorpusRecipe[]): CorpusStats[] {
  const names = [...new Set(recipes.map((recipe) => recipe.corpus))].sort();
  return names.map((corpus) => {
    const own = recipes.filter((recipe) => recipe.corpus === corpus);
    const mentions = (pattern: RegExp): number =>
      own.filter((recipe) => recipe.steps.some((step) => pattern.test(step.text))).length;
    return {
      corpus,
      recipes: own.length,
      ingredientLines: own.reduce((sum, recipe) => sum + recipe.ingredients.length, 0),
      steps: own.reduce((sum, recipe) => sum + recipe.steps.length, 0),
      recipesWithTimes: mentions(TIME),
      recipesWithTemperatures: mentions(TEMPERATURE),
    };
  });
}

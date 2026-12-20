/** The text of one recipe to convert. It stays on this machine and in the model call (ADR-016). */
export interface ConversionSource {
  /** Lowercase [a-z0-9_-]: names the Implementation and the source in provenance. */
  readonly id: string;
  readonly title: string;
  readonly url?: string | undefined;
  /** Ingredient lines as written; empty when the source has only directions. */
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
}

/** A recipe-graph id from any name: lowercase, with runs of other characters as one "-". */
export function slug(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]+/g, "-")
    .replaceAll(/^[-_]+|-+$/g, "");
  return cleaned === "" ? "recipe" : cleaned;
}

/** How provenance names this source ("src-<id>"), matching the fixtures. */
export function sourceRef(source: ConversionSource): string {
  return `src-${source.id}`;
}

/** Every span a node may cite: "src-x ingredient 2", "src-x step 1". */
export function sourceSpans(source: ConversionSource): ReadonlySet<string> {
  const ref = sourceRef(source);
  return new Set([
    ...source.ingredients.map((_, i) => `${ref} ingredient ${String(i + 1)}`),
    ...source.steps.map((_, i) => `${ref} step ${String(i + 1)}`),
  ]);
}

/** The source as the prompts show it, with the numbers that spans cite. */
export function renderSource(source: ConversionSource): string {
  const lines = (items: readonly string[]): string =>
    items.length === 0 ? "(none given)" : items.map((item, i) => `${String(i + 1)}. ${item}`).join("\n");
  return [
    `Title: ${source.title}`,
    `Source id: ${sourceRef(source)}`,
    `Ingredients:\n${lines(source.ingredients)}`,
    `Steps:\n${lines(source.steps)}`,
  ].join("\n");
}

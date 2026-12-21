// Storage conditions: how an entry's free-text condition reads, and the lexicon's default steps.
import type { StorageCondition, StorageEntry } from "@honestonions/recipe-schema";

/**
 * A condition as written is a place, then qualifiers after commas ("fridge, wrapped"). No condition
 * is "as-made". The qualifier "opened" marks a bought package's shelf life once opened.
 * @experimental
 */
export function parseCondition(condition: string | undefined): { place: string; opened: boolean } {
  const [place = "", ...qualifiers] = (condition ?? "as-made").split(",").map((part) => part.trim());
  return { place, opened: qualifiers.includes("opened") };
}

/**
 * The entries that hold for food a recipe made: an opened package's shelf life is not one.
 * @experimental
 */
export function madeStorage(storage: readonly StorageEntry[] | undefined): readonly StorageEntry[] | undefined {
  const made = storage?.filter((entry) => !parseCondition(entry.condition).opened);
  return made?.length ? made : undefined;
}

/**
 * An entry with the lexicon's `enter` and `exit` wherever it writes none; an unknown place gets neither.
 * @experimental
 */
export function withDefaultSteps(entry: StorageEntry, conditions: readonly StorageCondition[]): StorageEntry {
  const { place } = parseCondition(entry.condition);
  const known = conditions.find((c) => c.id === place || c.aliases?.includes(place));
  const enter = entry.enter ?? known?.enter;
  const exit = entry.exit ?? known?.exit;
  return { ...entry, ...(enter ? { enter } : {}), ...(exit ? { exit } : {}) };
}

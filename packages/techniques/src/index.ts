import { contentId } from "@honestonions/recipe-schema";
import data from "../techniques.json" with { type: "json" };
import { LexiconFile, type Technique } from "./schema.ts";

export * from "./schema.ts";

/** A validated lexicon, with the content id a Cook records as its lexicon version. */
export interface Lexicon {
  readonly contentId: string;
  readonly techniques: ReadonlyMap<string, Technique>;
}

/** Validates a lexicon file and indexes it by technique id; throws if it's invalid. */
export function parseLexicon(value: unknown): Lexicon {
  const file = LexiconFile.parse(value);
  return { contentId: contentId(file), techniques: new Map(file.techniques.map((t) => [t.id, t])) };
}

/** The lexicon this package ships. */
export function loadLexicon(): Lexicon {
  return parseLexicon(data);
}

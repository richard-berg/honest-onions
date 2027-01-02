import * as z from "zod";
import { Bundle } from "./schema.ts";

/** Where the published JSON Schema for format 2 lives (ADR-013). */
export const JSON_SCHEMA_ID = "https://honestonions.org/schema/recipe-graph-2.schema.json";

/** The rules the Zod schema checks that the JSON Schema can't express, in the order the `$comment` lists them. */
export const UNEXPRESSED_RULES: readonly string[] = [
  "Reference IDs: the check symbol matches the kind and payload, and names do not use reserved ID syntax.",
  "Quantities: a fraction is reduced, and a range's top is above its bottom (the patterns check only the shape).",
  "Duration tables: every value except `by` is a canonical quantity.",
  "An L0 Implementation has non-empty `raw_ingredients` and an ordered chain of `op` nodes with no structured inputs.",
  "Canonical form: strings are NFC, numbers are safe integers, there are no nulls, and no object repeats a key.",
];

/** The JSON Schema (draft 2020-12) for a recipe-graph bundle file, generated from the Zod schema. */
export function bundleJsonSchema(): Record<string, unknown> {
  const { $schema, ...rest } = z.toJSONSchema(Bundle, { reused: "ref" });
  return {
    $schema,
    $id: JSON_SCHEMA_ID,
    title: "Honest Onions recipe-graph bundle, format 2",
    $comment: `Generated from packages/recipe-schema/src/schema.ts by \`pnpm schema\`; don't edit by hand. Checked by Zod but not here: ${UNEXPRESSED_RULES.join(" ")}`,
    ...rest,
  };
}

---
name: honest-onions-schema
description: "Checklist for changing the recipe-graph format in packages/recipe-schema: Zod schemas, the quantity grammar, units, canonical form, and content hashing. Read when adding or changing a fixture field, a quantity form, or a unit."
---

# Change the recipe-graph schema

Read `.agents/skills/honest-onions-domain/SKILL.md` first.

`@honestonions/recipe-schema` is **MIT**. It must never import `@honestonions/engines` (MPL-2.0) or `reference-data`, and it is pure (`scripts/boundaries.test.ts`). Anything a third party needs to read the format or compute a content address lives here.

1. **Check format compatibility.** Identify changes to fields, quantity forms or canonical rules and document their compatibility under the [version policy](../../../docs/spec/recipe-graph-2.md#20-version-policy). Run `pnpm schema` after changing `schema.ts` or patterns in `quantity.ts`. The checked-in `packages/recipe-schema/schema/recipe-graph-2.schema.json` is generated. A test checks freshness.
2. **Schemas are strict.** Objects are `z.strictObject` unless the existing neighbor is `z.looseObject` (provenance, equipment). Reuse the shared field types at the top of `schema.ts` (`Id`, `QtyStr`, `Amount`, `QtyField`, `EdgeQty`, `State`, `Measured`, `Hold`, `Duration`) instead of a new `z.string()`.
3. **Quantities are strings in canonical form.** Validate with `isCanonicalQuantity()` / `isCanonicalRate()` (via `QtyStr` / `Amount`). Never accept a JSON number for an amount. Grammar changes go in `quantity.ts` and `rational.ts` with round-trip tests (`parseQuantity()` ∘ `formatQuantity()` is the identity on canonical strings).
4. **Units** are UCUM codes in `units.ts` (factors from NIST, not UCUM's tables). Named units (`{clove}`) are Product-scoped facts, not entries in `UNITS`.
5. **Hashing is frozen.** `implementationId()` must give the same digest for every existing Version. `packages/engines/test/composition.test.ts` pins `chocolate-pots-de-creme` against an independent Python canonicalizer. Any changed digest for an existing Version requires investigation. A breaking format change requires a separate major-version decision.
6. **Optional fields must not change old hashes:** a new optional field that existing fixtures don't use leaves their digests alone. Never add a default that writes the field into existing objects.
7. **Export** the new schema and its `z.infer` type from `schema.ts` (types at the bottom, in the existing list).
8. **Tests** go in `packages/recipe-schema/test/`, importing from `../src/index.ts`. Copy the `it.each` style of `schema.test.ts`: one case per accepted and per rejected form.
9. **Docs.** Update the relevant domain model section and examples. Keep the distinction between proposed and settled notation.

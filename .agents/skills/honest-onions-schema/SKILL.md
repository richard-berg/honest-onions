---
name: honest-onions-schema
description: "Checklist for changing the recipe-graph format in packages/recipe-schema: Zod schemas, the quantity grammar, units, canonical form, and content hashing. Read when a brief adds or changes a fixture field, a quantity form, or a unit."
---

# Change the recipe-graph schema

Read `.agents/skills/honest-onions-domain/SKILL.md` first.

`@honestonions/recipe-schema` is **MIT**. It must never import `@honestonions/engines` (MPL-2.0) or `reference-data`, and it is pure (`scripts/boundaries.test.ts`). Anything a third party needs to read the format or compute a content address lives here.

1. **Is it a format change?** Adding, removing, or changing the meaning of a field, a quantity form, or a canonical rule changes the format, and issues that do it carry the `format-change` label. The brief must say so and give the exact Zod change. `schema.ts` and `canonical.ts` are protected: the guard asks the operator before each edit. After any change to `schema.ts` (or to the patterns in `quantity.ts`), run `pnpm schema`: the checked-in `packages/recipe-schema/schema/recipe-graph-1.schema.json` is generated, a test fails while it is stale, and it is never edited by hand.
2. **Schemas are strict.** Objects are `z.strictObject` unless the existing neighbor is `z.looseObject` (provenance, equipment). Reuse the shared field types at the top of `schema.ts` (`Id`, `QtyStr`, `Amount`, `QtyField`, `EdgeQty`, `State`, `Measured`, `Hold`, `Duration`) instead of a new `z.string()`.
3. **Quantities are strings in canonical form.** Validate with `isCanonicalQuantity()` / `isCanonicalRate()` (via `QtyStr` / `Amount`). Never accept a JSON number for an amount. Grammar changes go in `quantity.ts` and `rational.ts` with round-trip tests (`parseQuantity()` ∘ `formatQuantity()` is the identity on canonical strings).
4. **Units** are UCUM codes in `units.ts` (factors from NIST, not UCUM's tables). Named units (`{clove}`) are Product-scoped facts, not entries in `UNITS`.
5. **Hashing is frozen.** `implementationId()` must give the same digest for every existing Version. `packages/engines/test/composition.test.ts` pins `chocolate-pots-de-creme` against an independent Python canonicalizer. A change that moves a digest is a stop-and-ask, unless the brief says it is intended and gives the new digest.
6. **Optional fields must not change old hashes:** a new optional field that existing fixtures don't use leaves their digests alone. Never add a default that writes the field into existing objects.
7. **Export** the new schema and its `z.infer` type from `schema.ts` (types at the bottom, in the existing list).
8. **Tests** go in a new file in `packages/recipe-schema/test/`, importing from `../src/index.ts`. Copy the `it.each` style of `schema.test.ts`: one case per accepted and per rejected form.
9. **Docs:** the domain model section the brief names, with the text it gives. Notation stays *Proposed* until the operator ratifies it.

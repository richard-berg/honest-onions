# Conformance data

What another implementation of [recipe-graph](../docs/spec/recipe-graph-2.md) runs to check itself. MIT.

| Directory | Holds |
|---|---|
| [`canonical/`](canonical/README.md) | Golden vectors: canonical text, content ids, and inputs a Hasher refuses |
| [`reader/`](reader/README.md) | Documents a Reader accepts or refuses |
| [`engines/`](engines/README.md) | What an Engine produces from given documents |

## Every MUST, and its case

Each row quotes the spec and names the data that pins it. `packages/engines/test/conformance-coverage.test.ts` fails when a MUST in sections 2–19 has no row, a quote no longer matches the spec, or a case file is missing.

| § | The spec says | Cases |
|---|---|---|
| 2 | `format` MUST match | `reader/reject-format.json` |
| 2 | A Reader MUST reject a version it doesn't know | `reader/reject-format-unknown-version.json`, `reader/reject-format-0x.json` |
| 2 | a Reader MUST reject a member that this document doesn't define for it | `reader/reject-unknown-member.json` |
| 3 | A Reader MUST reject: | `canonical/reject-duplicate-key.json`, `canonical/reject-duplicate-key-escaped.json`, `canonical/reject-fraction.json`, `canonical/reject-exponent.json`, `canonical/reject-unsafe-integer.json`, `canonical/reject-lone-surrogate.json`, `canonical/nesting-depth.json`, `canonical/reject-nesting-depth.json` |
| 3 | a Hasher MUST reject `null` anywhere | `canonical/reject-null.json` |
| 3 | A Hasher MUST also reject a string or member name that isn't in Unicode NFC. It MUST NOT normalize it | `canonical/reject-nfd-string.json`, `canonical/reject-nfd-key.json` |
| 4 | Product, Technique and EquipmentType ids MUST follow the [reference ID contract](reference-ids.md) | `reader/reject-product-slug.json`, `reader/reject-technique-checksum.json`, `reader/reject-equipment-kind.json` |
| 4 | A Reader MUST check the kind (`p`, `t` or `e` respectively), length, alphabet and check symbol at every definition and typed reference | `reader/reject-product-slug.json`, `reader/reject-technique-checksum.json`, `reader/reject-equipment-kind.json` |
| 4 | Slugs and aliases MUST NOT stand in for ids | `reader/reject-product-slug.json`, `reader/reject-technique-checksum.json`, `reader/reject-equipment-kind.json` |
| 4 | A required `slug` follows the general id grammar | `reader/reject-reserved-slug.json` |
| 4 | Slugs and aliases MUST NOT have the reserved shape of a reference id, even with a wrong check symbol. | `reader/reject-reserved-slug.json` |
| 5 | A Reader MUST reject a quantity that isn't canonical, or that names an unknown unit | `reader/reject-quantity-unreduced.json`, `reader/reject-quantity-unknown-unit.json` |
| 5 | An Engine MUST do arithmetic on quantities exactly | `engines/exact-thirds.json` |
| 5 | An Engine MUST NOT assume a density | `engines/no-assumed-density.json`, `engines/convert-two-facts.json`, `engines/convert-never-three-facts.json`, `engines/convert-direct-wins.json`, `engines/convert-first-fact-wins.json` |
| 5 | A Reader MUST reject a rate whose unit no such param is counted in | `reader/reject-rate-without-param.json` |
| 6 | Every `produces` port MUST have an entry in `outputs` | `reader/reject-produces-without-output.json` |
| 6 | Node ids MUST be unique within a recipe | `reader/reject-duplicate-node-id.json` |
| 6 | An open input MUST NOT have `qty` | `reader/reject-open-input-qty.json` |
| 6 | Both MUST name an `op` in the same recipe | `reader/reject-control-not-op.json` |
| 6 | it MUST be exactly one of: | `reader/reject-interject-shape.json` |
| 6 | A Reader MUST reject a `for`, `every`, or `cost` that isn't a duration | `reader/reject-interject-past-end.json` |
| 6 | A Reader MUST reject a recipe in which: | `reader/reject-duplicate-node-id.json`, `reader/reject-dangling-edge.json`, `reader/reject-dangling-output.json`, `reader/reject-unknown-slot.json`, `reader/reject-when-non-state.json`, `reader/reject-unknown-param.json`, `reader/reject-bind-without-source.json`, `reader/reject-cycle.json` |
| 6 | Its id identifies one occurrence within the op and MUST be unique there | `reader/reject-placement-id.json` |
| 6 | The vessel MUST be a slot in this op's `uses` | `reader/reject-placement-vessel.json` |
| 6 | The target MUST name an earlier placement in this list | `reader/reject-placement-target.json`, `reader/accept-placements.json` |
| 6 | A Reader MUST reject invalid references | `reader/reject-placement-input.json`, `reader/reject-placement-slot.json`, `reader/reject-placement-target.json`, `reader/reject-placement-vessel.json` |
| 6 | A Reader MUST reject `role` on a `food` or `appliance` op | `reader/reject-food-role.json`, `reader/reject-appliance-role.json`, `reader/accept-service.json` |
| 6 | A Reader MUST reject a `per_batch` input with a compound quantity | `reader/reject-per-batch-compound.json`, `reader/reject-per-batch-unit.json`, `reader/reject-per-batch-ratio-group.json`, `reader/reject-per-batch-quantity.json`, `reader/accept-per-batch.json` |
| 6 | A Reader MUST reject a `per_batch` input without this single draw or without the named slot | `reader/reject-per-batch-slot.json`, `reader/reject-per-batch-draw.json`, `reader/accept-per-batch.json` |
| 7 | A `step` MUST be comparable with its `default` | `reader/reject-step-not-comparable.json` |
| 7 | an Engine MUST NOT switch recipes because of it | `engines/applies-does-not-switch.json` |
| 8 | a Reader that holds the recipe MUST reject a mismatch | `reader/reject-pin-version-mismatch.json` |
| 8 | A bought use MUST be `measured: "after"` | `reader/reject-bought-measured-before.json` |
| 8 | Every use and every choice option that is a use MUST resolve | `reader/reject-unresolved-use.json` |
| 8 | The pinned recipe MUST produce the Product or one of its subtypes | `reader/reject-pin-supertype.json` |
| 8 | The child MUST have a state param for each state asked | `engines/state-without-param.json` |
| 6 | which MUST NOT be empty | `reader/reject-empty-state-list.json` |
| 8 | an Engine MUST make the one that comes first | `engines/state-list-first-in-product-order.json` |
| 8 | It MUST only tighten the child's storage | `reader/reject-hold-loosens.json` |
| 9 | `default` MUST be a key of `options` | `reader/reject-default-not-an-option.json` |
| 9 | An Engine MUST NOT invent a substitute or choose an option not offered | `engines/choice-not-offered.json` |
| 11 | The three polling members MUST appear only with `intermittent` | `reader/reject-polling-not-intermittent.json` |
| 11 | A table's `by` MUST name a state param | `reader/reject-duration-by-non-state.json`, `reader/accept-duration-table-per.json` |
| 11 | A Reader MUST reject a duration with any other member | `reader/reject-duration-unknown-member.json`, `reader/reject-duration-unknown-row.json`, `reader/accept-duration-overhead.json` |
| 12 | An output's `storage` and a use's `hold` MUST only tighten | `reader/reject-output-storage-loosens.json`, `reader/reject-hold-loosens.json` |
| 13 | It MUST NOT form a cycle, and every entry MUST exist | `reader/reject-is-a-cycle.json`, `reader/reject-is-a-unknown.json` |
| 13 | A Product counted in `{serving}` MUST have a conversion fact | `reader/reject-serving-without-fact.json` |
| 13 | Every id in `allergens` MUST be one of: | `reader/reject-unknown-allergen.json` |
| 16 | An L0 recipe MUST have non-blank `raw_ingredients` | `reader/reject-l0-without-ingredients.json`, `reader/reject-l0-not-a-chain.json` |
| 16 | An Engine MUST refuse to expand or scale it | `engines/refuses-l0.json` |
| 17 | a Hasher MUST bring a recipe, Product, or Version into **canonical form** | `canonical/implementation-defaults.json`, `canonical/implementation-sets.json`, `canonical/product.json`, `canonical/version.json` |
| 17 | A duplicate element MUST be rejected | `canonical/reject-duplicate-set-element.json` |
| 17 | the same document MUST keep the same id | `canonical/implementation-minimal.json`, `canonical/implementation-defaults.json`, `canonical/implementation-sets.json`, `canonical/product.json`, `canonical/version.json` |
| 17 | A Hasher MUST reproduce every `canonical` text and `id` | `canonical/*` |
| 18 | `meta.created` MUST be a UTC time | `reader/reject-created-fraction.json` |
| 18 | It MUST have exactly one entry for each and no others | `reader/reject-lock-missing.json`, `reader/reject-lock-extra.json`, `reader/accept-version.json` |
| 18 | The locked Version MUST be of the pinned Implementation | `reader/reject-lock-wrong-recipe.json`, `reader/reject-lock-version-mismatch.json` |
| 18 | A Version with a record MUST have a parent | `reader/reject-lineage-without-parent.json` |
| 18 | A Reader MUST reject a record of another shape | `reader/reject-lineage-record.json` |
| 18 | The ids in a record's `from`, and those in its `to`, MUST each be distinct | `reader/reject-lineage-repeated-id.json` |
| 19 | An Engine MUST refuse a recipe that uses itself | `engines/refuses-self-use.json` |
| 19 | An expansion's result MUST depend only on the documents and the options given | `engines/*` |
| 19 | quantities, batches, and shopping lines an Engine MUST produce | `engines/*` |

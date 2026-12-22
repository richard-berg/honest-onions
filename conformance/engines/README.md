# Engine conformance cases

Inputs and expected outputs for the engines (technical-design ADR-013), as data, so another implementation can run the same cases. MIT, like `@honestonions/recipe-schema`, whose `ConformanceCase` Zod schema (`packages/recipe-schema/src/conformance.ts`) defines the format.

A case runs against the documents in its `bundles` (an array of Bundles); without it, against the golden fixtures in `fixtures/recipes/` (all bundles loaded into one library). Each `*.json` file is one case, in one of three forms, chosen by `op`:

| `op` | Inputs | `expect` |
|---|---|---|
| `expand` | `implementation`, and `options` (`params`, `select`, `choose`, `includeOptional`) | Any of: `issues`, `selections`, `decisions`, `outputs`, `batches`, `quantities`, `shopping`, `optional`, `allergens` |
| `dependents` | `product` | Direct dependents (one hop): Implementation id → the Implementation it pins |
| `history` | `history` (a file of `fixtures/history/`), and `base`, `ours`, `theirs` (names of its Versions) | `compatibility`, `reasons`, `changes`, `conflicts`, and optionally `merged` |

For `expand`, a case checks only the keys it names. `selections` are compared in full, in order; `override` is compared only where the case states it. `decisions` maps a choice path to the option taken and who decided it. `outputs` is the expansion's output map, in full. `batches` lists the shared batches in order, with each member's demand. `quantities` maps a node path to its displayed quantity. `shopping` maps a Product to its line's totals joined with ` + `, or `null` for no such line. `allergens` maps an allergen to the bought Products that carry it. Quantities are the canonical display text.

For `history`, `compatibility` and `reasons` (each a `part` and `at`) are the interface diff from `base` to `theirs`, each resolved by its own Lock. `changes` is the semantic diff from `base` to `theirs`, in full. `conflicts` are those of the three-way merge of `ours` and `theirs` against `base`, in full. `merged` names the Version whose recipe and Lock the merge's draft must equal.

`notes` is free text for what no engine produces yet (the schedule, lint). It is never checked.

## Checking ours

`pnpm verify` runs `packages/engines/test/conformance.test.ts` over every case. A case changes only where the engines' settled rules change; a new rule adds a case.

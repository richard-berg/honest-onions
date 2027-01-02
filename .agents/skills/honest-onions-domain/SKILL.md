---
name: honest-onions-domain
description: "Honest Onions vocabulary (Product vs Implementation, recipe graph vs history graph, pins, choices, batches, quantities, storage, maturity) and the one canonical function for each rule. Read before writing any engine, schema, or test code."
---

# Honest Onions domain rules

Two rules matter more than anything else here:

1. **Every rule has one canonical definition** in `@honestonions/recipe-schema` or `@honestonions/engines`. Call it even for simple arithmetic. If the existing function does not fit, extend it or factor out a shared function and test its callers.
2. **Use domain vocabulary.** For terms missing here, consult `docs/domain-model.md`.

## Canonical definitions: call these

Engines import `@honestonions/recipe-schema` by name and their own folders by relative path (`../core/index.ts`).

| Concept | Function | File |
|---|---|---|
| Parse a fixture file (strict JSON: no duplicate keys, no floats) | `parseStrictJson()`, then `Bundle.parse()` | `recipe-schema/src/json.ts`, `schema.ts` |
| Canonical-form problems in raw JSON (NFC, safe integers, no null) | `canonicalProblems()` | `recipe-schema/src/canonical.ts` |
| A content address (`sha-256:<hex>` over JCS) | `contentId()`, `canonicalJson()` | same |
| A recipe's content id (what a version lock names) and its canonical form | `implementationId()`, `canonicalForm()` | same |
| Parse / write a quantity string | `parseQuantity()`, `formatQuantity()`, `isCanonicalQuantity()` | `recipe-schema/src/quantity.ts` |
| A rate ("1 [cup_us] per {guest}") | `parseRate()`, `parsePer()`, `isCanonicalRate()` | same |
| Scale a quantity by a factor | `scaleQuantity()` | same |
| Compare or divide two quantities of one dimension | `compareQuantities()`, `quantityRatio()` | same |
| Convert across dimensions (volume ↔ mass ↔ count) | `convertQuantity(q, like, conversionsOf(lib, product))` | `quantity.ts`, `engines/src/core/library.ts` |
| What a cook sees ("about ⅞ cup", "½ cup") | `displayQuantity()`, `displayRational()`, `roundKitchen()` | `quantity.ts`, `rational.ts` |
| A scale factor as words ("down about 15%") | `displayScale()` | `rational.ts` |
| Exact arithmetic | `rat()`, `add`, `sub`, `mul`, `div`, `cmp`, `eq`, `ceil()` | `rational.ts` |
| Units: dimension, base factor, named or not | `unitDef()`, `isNamedUnit()`, `measureKey()`, `termToBase()` | `units.ts`, `quantity.ts` |
| Load fixtures into a library (checks pins, holds, subtypes) | `buildLibrary(bundles)`; problems are in `lib.issues` | `engines/src/core/library.ts` |
| Is Product A a subtype of B; its ancestors | `isA()`, `lineage()` | same |
| A Product's conversion facts / storage, inherited through `is_a` | `conversionsOf()`, `storageOf()` | same |
| Which output port of an Implementation makes a Product | `portFor()` | same |
| Recipes that depend on a Product (through pins only) | `dependents()` | same |
| Storage for a producer, looking first at its step, then the output, then the Product | `storageFor()` | same |
| A pin's label (`buy`, `buy:<sku>`, or an Implementation id) | `pinLabel()` | same |
| Structural problems in one Implementation (cycles, refs, slots, polling) | `graphIssues()` | `engines/src/core/graph.ts` |
| Order nodes so each comes after what it draws | `topoOrder()`; a node's sources: `dependencies()`, `refOf()`, `nodeOfRef()` | same |
| Expand a recipe: pins, choices, scaling, `step` rounding, `applies`, shared batches, inline alternatives | `expand(lib, implId, opts)` | `engines/src/core/expand.ts` |
| What feeds a port in an expansion | `upstream()` | same |
| A recipe's allergens (from its expansion's leaves) | `allergens()` | `engines/src/core/allergens.ts` |
| Sort ids and names the same on every host | `compareCodeUnits()`, never `localeCompare()` | `engines/src/core/order.ts` |
| Equipment types: registry, "can X serve Y", a slot's types, a kitchen | `buildEquipmentRegistry()`, `canServe()`, `slotTypes()`, `resolveEquipment()`, `equipmentIssues()` | `engines/src/core/equipment.ts` |
| Shopping list, purchase units | `shoppingList(exp, lib)` | `engines/src/scale/index.ts` |
| Pan-area scale suggestion | `panAreaScale()` | same |
| Suggested sub-recipe batch sizes | `trimBatches()` | same |
| Lint rules | `RULES`, `lintImplementation()`; maturity hints: `maturitySuggestions()` | `engines/src/lint/index.ts` |
| Default storage maximum for a condition | `imputedStorageMax()` | `engines/src/core/storage.ts` |
| One storage entry's limit and a duration's range in seconds | `limitOfEntry()`, `durationSpan()` | `engines/src/core/amounts.ts` |
| Typical seconds and time remaining after a shared batch splits | `durationSeconds()`, `remainingDuration()` | `engines/src/core/timing.ts` |
| Schedule and check a timeline | `schedule()`, `validateTimeline()` | `engines/src/schedule/index.ts` |
| Compare scheduling goals | `compareGoals()` | `engines/src/schedule/model.ts` |
| Text output for cards, expansions, shopping lists and reviews | `renderImplementation()`, `renderExpansion()`, `renderShopping()`, `renderReview()` | `engines/src/render/index.ts` |
| Printable recipes and guided steps | `renderPrint()`, `focusSteps()`, `renderFocus()` | `engines/src/render/index.ts`, `engines/src/render/focus.ts` |
| Timeline text | `renderTimeline()` | `engines/src/schedule/text.ts` |

Within the scheduler, `limitOf()` in `engines/src/schedule/storage.ts` uses the as-made entry when present and otherwise takes the longest limit among the entries. The scheduler imports `durationSpan` as `span` and `durationSeconds` as `seconds` through `engines/src/schedule/duration.ts`.

## Vocabulary

- **Two graphs, never "the graph".** The **recipe graph** is the DAG of nodes inside one recipe. The **history graph** is Versions, branches, and merges. Say which one you mean.
- **Product vs Implementation.** A **Product** is a kind of food *in a state* (`whipped-cream`, soft peaks): the interface. An **Implementation** is one recipe that `produces` one or more Products: the implementation. A parent depends on a Product, never on a recipe directly. In code and fixtures, "impl" means an Implementation id.
- **Pin.** Every `use` names exactly one way to get its Product: `{ "implementation": "<id>" }` (optionally `"version"`) or `{ "buy": {} }`. There is no "any" and no ranking. A pin may name the Product or a subtype (`is_a`), never a parent type.
- **Buy is a pin, not an Implementation.** A bought use is a shopping-list leaf (`XNode.bought`).
- **Choice.** A closed set of options inside one recipe, with the author's default. Resolution order: a parent's `choose`, the cook's pick, a saved preference, the default. `Decision.by` records which.
- **Select** (`ExpandOptions.select`) is an *author's what-if* that replaces a pin everywhere. **Choose** is the *cook's* pick among offered options. Don't mix them up.
- **Choices** represent all cook decisions. Extract [shared preparations](../../../docs/choice-coverage.md) and verify nested and progressive batching. Mark one explicit input per quantity-dependent duration. Keep L2+ execution independent of input order.
- **Version** is immutable and content-addressed (`contentId()`). "Editing a recipe" means a new Version; nothing mutates one.
- **Cook** is one execution of a Version (a run), with its own bindings: deadline, choices, equipment, mode. It is not a person and not a verb.
- **Quantities are exact rationals** in canonical strings: `1/2 [cup_us]`, never `0.5`. Units are UCUM codes (`[cup_us]`, `g`, `Cel`); named units are Product-scoped and written `{clove}`. Never use JS floats for amounts; use `Rational`.
- **Measured before / after.** "1 onion, chopped" is measured before the transform; "1 cup chopped onion" after. Only after-measures convert through the Product's facts, and converted amounts are approximate.
- **Cross-dimension conversion** goes only through Product facts (`conversionsOf()`), never a global density (invariant 4).
- **Scale param and `step`.** A recipe scales on its params. A `step` makes whole batches (whole pies): demand rounds *up* to whole steps, and the rest is a **leftover output** or `Selection.surplus`. **`applies`** bounds what is *made*, after that rounding; scaling outside it is an issue, never a silent switch.
- **Shared batch.** Uses of the same recipe, version, port, measuring basis, state, and resolved choices are made once at the summed demand (`Expansion.batches`). The cook may keep them `separate`.
- **Rate.** An amount per unit of a param (`1 [cup_us] per {guest}`); the engine multiplies it by the param's value.
- **Kitchen fractions.** Anything a cook sees uses halves, thirds, quarters, and eighths, else "about". Stored values stay exact.
- **Storage** is an attribute of what a step *outputs*, per condition (`fridge`, `freezer`, none = as made). A `hold` may only *tighten* it. Where no `max` is written, the scheduler **imputes** one (2 h as made, 3 days fridge, 3 months freezer) and says so.
- **Attention**: `active` (the cook's hands, 100%), `passive` (0%), `intermittent` (poll cost ÷ poll interval).
- **Maturity L0–L3.** L0 = raw import (unparsed ingredients, chained ops; expansion refuses it); L1 = structured ingredients; L2 = explicit edges, times, equipment; L3 = canonical Products and full facts.
- **Allergens** are what a recipe *has*, derived from its expansion's leaves. Never tag `x-free`.
- **Substitution is one way**: an Implementation that makes buttermilk from powder never implies the reverse.
- **Fixture `expect`** blocks: `expect.lint` records intended lint findings (`{ rule, at, suggest }`); `expect.open` holds the operator's open questions; `expect.resolved` their answers. The other `expect.*` cases are prose for reviewers; the asserted golden values are in `packages/*/test/`.

## Hard rules

- Engines and the schema are pure: no I/O, clock, randomness, locale, environment, or `console` (`scripts/boundaries.test.ts`). Only `packages/engines/src/cli.ts` reads files.
- MIT packages (`recipe-schema`, `converters`) never import the MPL engines. Engines never import `reference-data`; they take it as an argument.
- Deterministic output: iterate in a defined order (sorted ids, `topoOrder()`), never in hash or insertion order you didn't define. Sort strings with `compareCodeUnits()`: `localeCompare()` follows the host's locale.
- No verbatim third-party recipe prose, ever, in code, tests, fixtures, or commits.

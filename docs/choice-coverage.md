# Choice and merge acceptance cases

Acceptance cases for [#961](https://github.com/honest-onions/honest-onions/issues/961) and [#43](https://github.com/honest-onions/honest-onions/issues/43) in [Recipe Graph 2](spec/recipe-graph-2.md).

## Implementation coverage

The [composition tests](../packages/engines/test/composition.test.ts) cover identity, control work and invalid joins. The [partial preparation tests](../packages/engines/test/partial-preparations.test.ts) check the shared preparations in the recipe library. The [timing tests](../packages/engines/test/schedule-batched.test.ts) exercise all six measured steps.

The current inline representation requires Implementation-wide IDs. Repeated local IDs, comprehensive nested branch contracts and full equipment continuity across extraction remain open. The matrix below includes those outstanding cases.

## Recipe cases

| Fixture | Assertions for new graphs |
|---|---|
| [Baking](../fixtures/recipes/baking.json) | One coat decision. Include draws cake and ground crumbs once. Omit routes `chill` to `temper`, with no crumbs, grinding, processor reservation or coating. Neither partial combination is selectable. |
| [Pie dough](../fixtures/recipes/pie-dough.json) | Run the [#74 method cases](domain-model.md#inline-choice-subgraphs). Skipping browning returns `unload.shell` with its port intact. Omit the pinned cream without sugar or sweetening work. Test cream alone and sweetened cream where offered. Omit the chocolate drizzle as a unit and retain the set pie. |
| [Whipped cream](../fixtures/recipes/whipped-cream.json) | Exercise bound and unbound open inputs, absent garnish and each named garnish. Skipping bowl chilling leaves whisking runnable without an unmet `after`, cold equipment effects or chill time. Including it enforces the dependency. Test the progressive state split separately. |
| [Buttermilk](../fixtures/recipes/buttermilk.json) and [jollof](../fixtures/recipes/jollof.json) | Toggle independent ingredients singly, together and all off. In particular check the allergen difference with crayfish. Preserve amounts for remaining draws. |
| [Stock](../fixtures/recipes/stock.json) and [plated food](../fixtures/recipes/plated.json) | Test herbs and chopping together. An absent lime draw leaves the shared finishing work intact. |
| [Complex](../fixtures/recipes/complex.json) | Omit greens independently. Cross the baby-roots composition cases below with mushrooms, lemon and oil selected and omitted. |

Validate **all** alternatives before selection. Reject missing defaults, invalid output ports or state, ambiguous identity, absence at a required draw, cycles, private references across branches and missing child Locks even on inactive branches. Permit repeated local IDs scoped to different alternatives. Check exact Lock keys for pinned options and nested pins, no Lock for purchases, and lineage across extraction and inlining. Editing an inactive alternative or its child resolution changes the Version. Selecting one leaves the Version and Lock unchanged.

## Partial preparations

- **Baby roots.** Both consumers pin a preparation ending at `shock`. Bourguignon's `finish_roots` takes those roots and its own steam water. Exclude the standalone steam water, mushrooms, lemon, oil, salt and pepper even with a saved preference for lemon. The standalone consumer runs `steam` and `season` once each. Check both consumers together and separately against [composition](../packages/engines/test/composition.test.ts) and [shopping](../packages/engines/test/partial-preparations.test.ts) (#130).
- **Mixer cream.** Compare pourable, soft and stiff individually, in pairs and together. For compatible direct and nested demands run low and medium once. Remove the pourable share before high speed, then the soft share before continuing to stiff. Check the amounts remaining, state-specific yields, before and after measures, minimum batch size, equipment continuity, incremental durations and per-batch consumables. Preserve separate batches for bound inputs, incompatible choices or an explicit split. See [split timing](../packages/engines/test/schedule-split.test.ts) and [consumables](../packages/engines/test/per-batch.test.ts).

## Quantity-dependent durations

For new examples, identify [one input](domain-model.md#duration-quantities) for each linear and batched duration. Test all six fixture steps.

| Fixture | Quantity and checks |
|---|---|
| [Buttermilk](../fixtures/recipes/buttermilk.json) | Roll measures `divide.balls`, cook measures the rolled tortillas. Check pipeline timing with bench flour listed first. |
| [Marinade](../fixtures/recipes/marinade.json) | Sear measures salted cubes using the trimmed yield. Preserve four batches, scaling and overhead with both bacon-fat draws intact. |
| [Plated](../fixtures/recipes/plated.json) | Frying measures dredged celery or onion. Without a mass report the missing measure. Check the [timing diagnostic](../packages/engines/test/critical-path-notes.test.ts). |
| [Whipped cream](../fixtures/recipes/whipped-cream.json) | Hand whisking measures cream alone even when flavoring or sweetener has a comparable volume. Check each peak and the remaining share after a split. |

- **Validation.** Exercise missing, ambiguous, deleted and incompatible references, repeated draws, measured ports and a prior step with multiple inputs. Reordering must preserve the measured quantity. Never fall back to the first upstream input. Test edits to the reference against removal of its source.
- **Presentation.** Add carrots and potatoes to one pot and use the measured mixture for simmering. Require one vessel and no invented transfer. Show the additions together. Test missing mixture weight separately.
- **Order versus identity.** Permute distinct draws and retain every occurrence of repeated draws. Compare execution separately from canonical bytes. When sequence matters, assert the dependency between distinct steps. Never sort saved arrays to implement this rule.

## Merge cases

Extend the [fork fixture](../fixtures/history/fork-with-upstream.json) in tests. Exercise both branch orders for merge and the actual receiving direction for compatibility.

- Keep deterministic additions elsewhere, competing placement conflicts and deliberate repeated draws (#953). With explicit choices, merge independent branch edits and conflict on competing result edits. Verify topology after deletion and refactor.
- For the same pin changed on both sides, test a compatible descendant, a descendant changing yield or adding an allergen, unavailable comparison and divergent histories. Only the first auto-selects. Repeat for choice options. Never splice a pin to another resolution. Test a switch to purchase.
- Retain both F5 outcomes. Resolve the sugar conflict both ways. The yield change still requires acknowledgement. Test a draft different from both heads, a Lock-only change, affected parents, an unavailable resolution, and changing a trial choice after review. Recompute comparison and acknowledgement for the actual draft. Keep checks independent of write permission.
- With fridge storage retained, compare an absent maximum (three days imputed) to two, three and four days in both directions. Only shortening breaks. Show which side was imputed. Test adding or losing the whole condition separately.

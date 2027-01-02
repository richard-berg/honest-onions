# Reviewing recipe merges

**Operator review completed 2027-01-02** for [semantic diff and merge](https://github.com/honest-onions/honest-onions/issues/43).
This note compares the [proposed rules](../domain-model.md#change-requests-prs) with the household preview at [5587566](https://github.com/honest-onions/honest-onions/commit/558756660b4b3d4f67f0d240aa805d3bdff057f9).
The [settled rules](../domain-model.md#change-requests-prs) supersede this historical baseline. The table records the decisions and remaining implementation work. This review grants no write permissions.

## What a reviewer needs to know

The [fork fixture](../../fixtures/history/fork-with-upstream.json) separates two questions.

- **Do the edits fit together?** The [compatible example](../../conformance/engines/history-fork-compatible-update.json) keeps the fork’s sugar change and accepts upstream instructions and a longer fridge limit.
- **Can parents still use the recipe?** In the [breaking example](../../conformance/engines/history-fork-breaking-update.json), both sides change 100 g sugar, one to 60 g and the other to 120 g. Choosing a quantity resolves that conflict. The change from four servings to six still affects parents.

[Existing policy](../domain-model.md#floating-dependencies) requires explicit acceptance of a merge or a switch to another fork. Only a compatible update from the preferred upstream within the author’s constraint can float automatically. Existing Versions keep their Locks.

## Decisions with consequences for cooks

| Question | Observed behavior | Operator decision |
| --- | --- | --- |
| Should the later locked child always win? | For identical pins, if both sides change the Lock and one child Version descends from the other, merge takes the descendant. Ancestry alone says nothing about a change in yield or allergens. | Suggest the descendant and auto-select only a proven compatible upgrade. Require a choice for a breaking or unknown child comparison. Keep the pin and its exact Lock together, including for choice options. A purchase has no Lock. |
| Which compatibility result should the reviewer see? | [The preview](../../apps/web/src/ui/upstream-preview.tsx) compares the two saved heads. Trial choices can produce a third recipe. | Keep the saved comparison and separately compare the receiving head with the final draft under their exact Locks. Show affected parent uses. Require explicit acknowledgement of breaking changes. Refuse an unresolved comparison. |
| When does a fridge limit get shorter? | [Interface diff](../../packages/engines/src/core/interface-diff.ts) uses the imputed three days when a written maximum disappears. In reverse, it calls any newly written maximum breaking, even four days. | Compare effective limits in both directions. Disclose whether each limit was imputed. Replace the conservative prototype rule. Test three days imputed against two, three and four written days in both directions. |

For new authoring, [extract shared preparations](../domain-model.md#partial-preparations) and [identify one timing input](../domain-model.md#duration-quantities). Review changes to pins, parent paths and quantities explicitly.

## Implementation checks

- **Identity.** [Entities](../../packages/engines/src/core/entities.ts) match a node by ID and kind. A kind change appears as removal and addition. An input edge matches by consumer, source including port, and occurrence among draws from that source. [Diff](../../packages/engines/src/core/diff.ts) and its [round-trip tests](../../packages/engines/test/diff.test.ts) cover the canonical Implementation and Lock. Applying a diff keeps the receiving Implementation ID. It does not reconstruct parents, metadata or a Version ID. Check round trips across forks with different Implementation IDs.
- **Fields.** Take a one-sided change or identical edits. Keep quantities atomic. Retain a conflict for different edits to the same field, edit against deletion and incompatible additions under one key. [Text merging](../../packages/engines/src/core/merge.ts) combines edits on lines 1 and 3 of a three-line instruction. It conflicts on lines 1 and 2 because the edits touch. Retain that conservative behavior for `text`, `note` and `prep`.
- **Order.** [Canonical form](../../packages/recipe-schema/src/canonical.ts) and diff preserve `produces` order as well as node and input order. Keep the one-sided reorder rule and conflict on competing reorders. The [shared-addition test](../../packages/engines/test/contract-core-merge.test.ts) covers insertion at the same position. The regression below shows why different positions need a conflict.
- **History and lineage.** [Fork preview](../../apps/api/src/fork-preview.ts) uses parent links to find the nearest common ancestors and breaks ties by smallest Version ID. Child Locks never establish a merge base. [Lineage](../../apps/api/src/lineage-path.ts) follows first parents. Keep only records explaining surviving changes. An upstream edit to a step the fork split should trigger refactor review. Avoid replaying it onto a guessed step. The [API tests](../../apps/api/test/forks.test.ts) exercise second parents, undone splits and ID reuse.
- **Validation.** [Engine tests](../../packages/engines/test/merge.test.ts) check the recipe graph and optional caller checks. The dedicated `dangling-ref` pass checks missing node IDs. Other problems can surface as `invalid` or during [household draft checks](../../apps/api/src/routes/library.ts). Keep separate results for structural conflicts, exact Lock resolution, expansion, lint and [interface compatibility](../../packages/engines/test/interface-diff.test.ts).

### Regression at 5587566 — duplicate draw (fixed by #953)

1. Start with a mix step drawing `[flour, water]`. On both branches add one identical milk input node immediately before mix.
2. Change only the placement of its draw. Use `[milk, flour, water]` locally and `[flour, water, milk]` upstream.
3. In either argument order, `merge()` returns `[milk, flour, water, milk]` with zero conflicts. `graphIssues()` reports none. [Lint](../../packages/engines/src/lint/index.ts) reports `double-use`.

The original merge grouped new keys by predecessor and removed duplicates only within each group. The [merge tests](../../packages/engines/test/merge.test.ts) require an `order` conflict for the same added key at competing positions in either branch order. Deliberate repeated draws with distinct occurrence keys must survive.

## Independent work for [household change requests](https://github.com/honest-onions/honest-onions/issues/109)

1. **Proposal and edits.** Prototype a read-only comparison for a selected source and receiving ref using synthetic histories. Record both names, targets and sequence numbers, the common base and trial choices. Show the proposed edits relative to the receiving head. Invalidate the review on a changed head, even if it moved back. Test dismissal, reversed direction and unavailable histories. Decide which branch relationships can submit proposals and whether an edited proposal gets a new revision.
2. **Discussion.** Prototype a thread on a synthetic proposal revision. Anchor a comment to the reviewed Versions and an entity and field, or to the whole proposal. Keep comments on older revisions visibly separate after a reorder, removal or split. Decide who can read, reply, resolve or delete and how long comments persist before storing anything.
3. **Acceptance requires separate work.** The [current check](../../apps/web/src/ui/fork-check.tsx) rereads both heads after validation. A future write must recheck household access, both heads and the final draft together, then atomically save a Version with the receiving parent first and move only its ref. [A single target check](../../apps/api/src/objects.ts) cannot establish that both reviewed heads still match. Decide who may accept and which warnings require acknowledgement before enabling writes.

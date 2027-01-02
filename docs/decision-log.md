# Decision log

For maintainers tracing the reasons behind the [project phases](roadmap.md).

- **D1 [settled 2026-10-11] Scope staging (G1):**
  - **M0 "dogfood":**
    - an **online-only** web client;
    - one household;
    - Paprika and URL import;
    - LLM conversion to L2 plus a review UI;
    - focus mode with the scheduler;
    - grocery list.
  - **v1.0 store launch** = the rest of the v1 list, including offline (with the Expo apps).
  - **v1.x:** voice and video per step.
- **D2 [settled 2026-10-11] Licensing mechanics (G3):**
  - a **CLA**: a lightweight, Apache-style individual agreement through CLA-assistant;
  - an **AGPL §7 additional permission** for app-store distribution.
  - Tactus should adopt the same (tracked in the Tactus repo).
- **D3 [settled 2026-10-11]:** a meal-planner entry *is* a planned Cook (G12).
- **D4 [settled 2026-10-11] Build, with hedges against abandonware** (option A; see [technical-design](technical-design.md) ADR-014 to ADR-016).
  - **Hedges:**
    - independently reusable recipe-graph packages in this public repository (revised 2026-12-24, [#501](https://github.com/richard-berg/honest-onions/issues/501));
    - a design essay after R4;
    - start M0 from a copy-and-paste Tactus scaffold;
    - one-way borrowing under license tiers;
    - a sunset protocol.
  - **Revisit before M0 starts**, or sooner if any of these happens:
    - Cooklang adopts explicit edges and typed intermediates;
    - RecipeSage's maintainer wants a graph-based recipe model *and* relaxes the no-AI-code policy;
    - an open-source app ships reusable shared sub-recipes.
  - **Revisited 2026-12-19 ([#144](https://github.com/richard-berg/honest-onions/issues/144)): confirmed.** No trigger has fired since 2026-10-11:
    - **Cooklang:** not adopted. [Proposal 0027](https://github.com/cooklang/spec/pull/165) (named intermediate products, so explicit edges, without types) has been an open, unmerged PR since 2026-11-14 ✅. Watch it.
    - **RecipeSage:** its [README](https://github.com/julianpoy/RecipeSage#contributions-with-ai-content) still refuses any AI-assisted code ✅, and we found no plan there for a graph model.
    - **Sub-recipes:** nothing new. Read literally, this one was already true when D4 was settled: Mealie has shipped "recipe as ingredient" since [v3.5.0](https://github.com/mealie-recipes/mealie/releases/tag/v3.5.0) (2025-11-14) ✅, Tandoor lets a step be another recipe ✅, and Cooklang references recipes by path. We read the trigger as meaning what none of them has: a dependency on an abstract Product that interchangeable, versioned recipes satisfy.
- **D5 [settled 2026-10-11, revised the same day] License for each public surface** (ADR-008 table):
  - CC BY 4.0 for the specification text and MIT for the schema, conformance cases and format converters;
  - **MPL-2.0 for engines**;
  - **CC0 for reference data and the recipe commons**;
  - CC BY for the Technique lexicon;
  - AGPL-3.0-only for the app.
  - Data from sources that require attribution or share-alike (Open Food Facts, CIQUAL) lives in separate linked datasets.
  - The data contributor terms include a relicense clause.
- **ADR review [2026-10-11]:**
  - Settled: ADR-004, ADR-006 (Python still open until R3), ADR-009, ADR-011, ADR-013, ADR-014.
  - Still Proposed: ADR-005 (R6), ADR-007 (G2), ADR-010 (later).
- **D6, D8, D10–D12 [superseded]** See the delivery decision below.
- **D7 [settled 2026-12-19] Start M0 now, autonomously:**
  - M0 starts now instead of after the Tactus cutover, in parallel with Tactus. Every M0 epic stays in scope, including the editor (#100) and the sync protocol (#97).
  - Hosting: Cloud Run, as in Tactus (its ADR-014), in its own GCP project under the billing account Tactus will share; Postgres on Neon's free plan, as Tactus's testbed plans, until usage outgrows it. A home server is the fallback. The OpenTofu is written to be copied into Tactus.
  - The conversion model is chosen by an eval on a gold set from the operator's Paprika library (#99), not up front.
  - Format work that changes stored hashes (#15, #18) lands before the app stores Versions.
- **Backlog moved to GitHub [2026-10-23]:** the R/H task lists in the [roadmap](roadmap.md) became issues in the Project. Concrete todos no longer live in the docs.
- **D9 [settled 2026-12-22] `recipe-graph/1.0` and semantic versioning (#366, #404):**
  - the format is versioned by semantic versioning, starting at 1.0, and content ids hash only the major version;
  - 1.0 replaced the `0.x` drafts, breaking earlier recipe and Version ids;
  - amended 2026-12-29 ([#59](https://github.com/honest-onions/honest-onions/issues/59)). Compatibility begins at the first public format release. Until then, approved breaking changes amend 1.0 directly. Require [checked reference IDs](spec/reference-ids.md) and slugs now, migrate the fixtures and history in place and reject legacy IDs. The hash algorithm stays unchanged.
  - The reset to 1.0 discarded the previous raw L0 imports.
  - **Amended 2027-01-02.** The operator approved a breaking reset for [#963](https://github.com/honest-onions/honest-onions/pull/963). [Format 2.0](spec/recipe-graph-2.md) requires explicit choices, composed preparations and measured timing draws. Rebuild fixture histories and Locks with the new major. Older Versions and recorded Cooks are outside the reader contract.

- **D13 [settled 2026-12-26] Continuous development** ([#177](https://github.com/richard-berg/honest-onions/issues/177)):
  - We retired the four-week family trial and the formal alpha sign-off requirement. File each problem as it arises during family use, with the affected workflow and steps to reproduce it.
  - Milestones group features we'd like to ship together. Independent work can start and land across milestones as soon as its prerequisites are met, without waiting for a usage target, a coordinated release or milestone completion.
  - Technical dependencies still apply. External actions such as publishing packages or deploying the app still require separate authorization.

- **Delivery [settled 2026-12-27]** ([#500](https://github.com/honest-onions/honest-onions/issues/500)). Conductor replaces the Claude and Pi workflows, their harness freeze, and the automation portion of D7. The repository retains product guides, fixtures, tests and CI. Use independent review of the actual change instead of per-file approvals. The M0 scope, D9 format guarantees and D13 release boundaries still apply.

## Technique lexicon

**Settled 2026-10-11.** The operator selected a controlled vocabulary for [Techniques](domain-model.md#technique-lexicon).
Seed sources include the flow-graph Ac verbs, the UQAC action vocabulary, and the planned lexicon from Kumbhakern and colleagues.
[Issue 64](https://github.com/richard-berg/honest-onions/issues/64) tracks the lexicon work.

**Settled 2026-11-01.** The operator specified the polling defaults for intermittent work in [issue 123](https://github.com/richard-berg/honest-onions/issues/123).
That issue also records which techniques require supervision even when the equipment permits unattended work.

## Product registry

**Settled 2026-12-25.** The operator chose a shared registry with private household Products in [issue 60](https://github.com/richard-berg/honest-onions/issues/60).
A household can use a Product without waiting for promotion.
[Issue 59](https://github.com/richard-berg/honest-onions/issues/59) covers stable IDs and aliases separately.

## Equipment

**Settled by use.** The library check, snapshot resolution and scheduler established the [equipment registry](domain-model.md#equipment) rules from [issue 63](https://github.com/honest-onions/honest-onions/issues/63).
These cover IDs, aliases, consumables, unattended use, [capacity](https://github.com/honest-onions/honest-onions/issues/25) and [preheat time](https://github.com/honest-onions/honest-onions/issues/26).

[Issue 110](https://github.com/honest-onions/honest-onions/issues/110) covers [kitchen templates and confirmed household inventories](domain-model.md#kitchen-profiles-and-household-inventory).
Templates reduce the work of recording what a household owns.

**Settled 2026-10-11.** A vessel stays occupied until a transfer removes its contents.

**Settled 2026-11-01.** The operator approved sharing an item at the same temperature in [issue 10](https://github.com/honest-onions/honest-onions/issues/10).

**Open** — [Issue 26](https://github.com/honest-onions/honest-onions/issues/26) covers how the scheduler tracks oven state and adds missing preheats.
[Issue 27](https://github.com/honest-onions/honest-onions/issues/27) covers substitutes, size matching and how the scheduler infers vessel occupancy.
[Issue 348](https://github.com/honest-onions/honest-onions/issues/348) covers inferred cleaning.
The scheduler implements these proposals except for size matching. They still need operator approval.

**Settled 2026-12-25.** The operator chose option A for [equipment side effects](domain-model.md#operation-effects-and-validity-windows) in [issue 121](https://github.com/honest-onions/honest-onions/issues/121) (carbonara question Q14).
The carbonara example requires the cook to empty a bowl and reuse the warmth from draining pasta.

**Settled 2026-12-29.** [Issue 59](https://github.com/honest-onions/honest-onions/issues/59) introduced [checked reference IDs](spec/reference-ids.md) for equipment types and retained human lookup by slug or alias.

## Schedule goals

**Settled 2026-10-31.** The operator chose the [Cook's scheduling goals](domain-model.md#cook-an-execution-instance) in [issue 24](https://github.com/honest-onions/honest-onions/issues/24).
The original freshness score measured waits against storage limits alone.
[Issue 10](https://github.com/honest-onions/honest-onions/issues/10) set the default storage limits on 2026-11-01.

**Settled 2026-12-24.** In the [scheduling trial](https://github.com/honest-onions/honest-onions/issues/565), sautéed aromatics waited four minutes in a hot cooker while the cook prepared herbs.
That delay had the same cost as a four-minute wait for chopped herbs.
The operator chose option 3 in [issue 569](https://github.com/honest-onions/honest-onions/issues/569).
The [scheduler](https://github.com/honest-onions/honest-onions/issues/570) infers a shorter freshness allowance for food in a hot pan.
[Conversion](https://github.com/honest-onions/honest-onions/issues/571) records a hard limit when the source requires immediate use, even for food such as drained pasta.
The [exact oracle](https://github.com/honest-onions/honest-onions/issues/33) checks the scores and helps evaluate the comparison tolerances.

**Settled 2026-12-29.** The operator confirmed the 10-minute hot-pan freshness allowance in [the Schedule goals review](https://github.com/honest-onions/honest-onions/pull/877).
A written limit still takes precedence.

## Service

**Settled 2026-12-25.** The operator chose option C for service in [issue 132](https://github.com/honest-onions/honest-onions/issues/132).
The guava recipe specifies where to pour the soda and leaves the performer to the household.
Keeping assignments in the [Cook](domain-model.md#cook-an-execution-instance) lets the household change servers without editing the recipe.
Under the [version policy](spec/recipe-graph-2.md#20-version-policy) in D9, the proposed service fields extend prerelease 1.0 in place.

**Open** — [Issue 117](https://github.com/honest-onions/honest-onions/issues/117) covers scheduling and focus mode for multiple people in one Cook.
The first experiment used one cook's attention limit for all pending work.
[Pull request 899](https://github.com/honest-onions/honest-onions/pull/899) lets replanning preserve existing overlaps so that one person's progress need not delay another's independent work.

## Version history

**Settled 2026-10-11.** The operator chose SHA-256 to hash [canonical JSON](technical-design.md#adr-002-canonical-format-our-own-json-format-with-an-mit-schema-settled-revised-2026-10-11-after-r4a) for [Version IDs](domain-model.md#version-immutable-content-addressed).
The [schema adoption review](research/schema-adoption.md#2-content-addressing) (R4a) led to the `sha-256:` prefix.
Including the algorithm name allows a future change of algorithm.

**Open** — [Issue 18](https://github.com/honest-onions/honest-onions/issues/18) covers the proposed [Version and Ref objects](domain-model.md#version-and-ref-objects).
[Issue 48](https://github.com/honest-onions/honest-onions/issues/48) covers the proposed format for golden histories.

The [versioning decision](technical-design.md#adr-003-versioning-content-addressed-objects-in-our-own-db-github-as-a-mirror-settled-id-format-revised-2026-10-11-after-r4a) makes GitHub an optional mirror.
[Issue 115](https://github.com/honest-onions/honest-onions/issues/115) covers the mirror, including [local review](domain-model.md#local-mirror-review).

**Settled 2026-12-25.** The operator chose the update rules for [floating dependencies](domain-model.md#floating-dependencies) in [issue 45](https://github.com/honest-onions/honest-onions/issues/45).
Authors can follow several forks while keeping control over which upstream can supply automatic updates.

## Product identity and pins

**Settled 2026-10-11.** The operator chose [Products](domain-model.md#product-the-interface) as the contract between recipes.
The [taxonomy work](https://github.com/honest-onions/honest-onions/issues/58) (G13) covers identity by role, state and sensory properties.
[Cole Peterson's 2025 analysis](academic-prior-art.md#recipe-dsls-and-ontologies) found about 5% ingredient overlap between intermediates with the same name.
In the [pie examples](../fixtures/recipes/pie-dough.json), crumb crusts had little prospect of separate reuse.
The operator kept them as ways to make a baked shell and left dough temperature to the author.
The operator also chose one-way substitution and separate [recipe and purchase pins](domain-model.md#pins-and-purchases).

**Settled 2026-10-13.** The [stock review](../fixtures/recipes/stock.json) established the subtype and inheritance rules.
The operator clarified that Product conversions supply defaults for the bought form because yield and evaporation can change density.
On 2026-10-14 the operator approved progressive states so that one batch can supply several endpoints.

**Settled by use 2026-10-31.** The [composition review](roadmap.md#done-so-far) (R4b) and [issue 4](https://github.com/honest-onions/honest-onions/issues/4) examined the conversion notation.
Expansion and shopping use the [conversion facts](domain-model.md#product-registry-and-conversion-facts) from [issue 7](https://github.com/honest-onions/honest-onions/issues/7).

## Package scans

**Settled.** The [pantry work](https://github.com/honest-onions/honest-onions/issues/106) left SKU identity open until the [barcode comparison](https://github.com/honest-onions/honest-onions/issues/647).
The operator chose a shared SKU registry with private household overrides and explicit shopper confirmation on every scan.
[Pull request 913](https://github.com/honest-onions/honest-onions/pull/913) implements [package lookup](domain-model.md#package-scans-and-pantry-balances) in memory.
[Pull request 919](https://github.com/honest-onions/honest-onions/pull/919) adds private storage for household overrides and reviewed Product links.
The [food data decision](technical-design.md#adr-011-nutrition-and-food-data-settled-2026-10-11) keeps external catalogs separate.

**Settled 2026-12-29.** The operator chose reviewed repository changes for the shared SKU registry.

## Nutrition and allergens

[Issue 108](https://github.com/honest-onions/honest-onions/issues/108) covers [recipe nutrition estimates](domain-model.md#nutrition-estimates).

**Settled 2026-10-11.** The operator chose to tag [allergens](domain-model.md#allergens) present in a food.
On 2026-11-01 the operator added EU allergen tags in [issue 126](https://github.com/honest-onions/honest-onions/issues/126).

**Open** — On 2026-12-21 the driver proposed a fixed list in [issue 118](https://github.com/honest-onions/honest-onions/issues/118).
The proposal includes `beef` and `pork` because the fixtures already use them.

## One choice mechanism and merge review

**Settled by the operator 2027-01-02** in [#43](https://github.com/honest-onions/honest-onions/issues/43), extending [#74](https://github.com/honest-onions/honest-onions/issues/74). Optionality belongs in authoring. Use [choice results](domain-model.md#choice-results) for every cook-selectable alternative, including returning a shared input unchanged and contributing nothing where allowed. At L2+ express sequence with dependencies. [#961](https://github.com/honest-onions/honest-onions/issues/961) tracks implementation.

Prefer composition of existing primitives when it preserves the required behavior. For [partial preparations](domain-model.md#partial-preparations), extract and pin the shared work. Verify shopping, batch splitting and timing for each consumer. Keep state parameters and progressive states. No new branching or intermediate-output grammar is needed for these cases.

Require [one explicit input](domain-model.md#duration-quantities) for each quantity-dependent duration. A combined quantity can come from a measured output. The editor can group work in the same vessel.

The [merge contract](domain-model.md#change-requests-prs) requires compatible descendant Locks for automatic competing updates, a separate receiving-head comparison with the resolved draft, explicit acknowledgement of breaking changes and symmetric effective storage comparisons. See [acceptance cases](choice-coverage.md).

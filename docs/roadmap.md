# Honest Onions — roadmap and next steps (2026-10-11)

**Constraint (Settled):**
- Tactus has priority until its Sept 2027 cutover.
- Until then, Honest Onions work is limited to **design, research, and pure-engine prototypes**. All of it can be delegated to AI agents and needs no infrastructure.
- No hosted services, apps, or crawling yet.

**Labels:**
- **[ready]** means concrete enough to file as a GitHub issue now.
- **[decide]** needs a decision from the user first.
- **[later]** is phased after Tactus.

## Phase R: research and design (now → Sept 2027)

### Decisions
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
  - Tactus should adopt the same; to be recorded in that repo.
- **D3 [settled 2026-10-11]:** a meal-planner entry *is* a planned Cook (G12).
- **D4 [settled 2026-10-11] Build, with hedges against abandonware** (option A; see [technical-design](technical-design.md) ADR-014 to ADR-016).
  - **Hedges:**
    - a public `recipe-graph` repo when R4 lands;
    - a design essay after R4;
    - start M0 from a copy-and-paste Tactus scaffold;
    - one-way borrowing under license tiers;
    - a sunset protocol.
  - **Revisit before M0 starts**, or sooner if any of these happens:
    - Cooklang adopts explicit edges and typed intermediates;
    - RecipeSage's maintainer wants a graph-based recipe model *and* relaxes the no-AI-code policy;
    - an open-source app ships reusable shared sub-recipes.
- **D5 [settled 2026-10-11, revised the same day] License for each public surface** (ADR-008 table):
  - MIT for the spec and converters;
  - **MPL-2.0 for engines**;
  - **CC0 for reference data and the recipe commons**;
  - CC BY for the Technique lexicon;
  - AGPL for the app.
  - Data from sources that require attribution or share-alike (Open Food Facts, CIQUAL) lives in separate linked datasets.
  - The data contributor terms include a relicense clause.
- **ADR review [2026-10-11]:**
  - Settled: ADR-004 (three packages, one per license tier), ADR-006 (Python still Open until R3), ADR-009, ADR-011 (FDC only through v1.0; CIQUAL deferred to v1.x+; Open Food Facts as a linked dataset, never merged), ADR-013, ADR-014.
  - Still Proposed: ADR-005 (R6), ADR-007 (G2), ADR-010 (later).
- **Working mode [2026-10-11]:**
  - a few hours per week of operator time;
  - **R4 first**, then R3;
  - research and engine code live in this repo until H2.

### Research and spikes
- **R1 [ready] Legal consult brief (G2).**
  - Write a one-page brief covering:
    - the crawl posture (index-only);
    - private user imports;
    - the paraphrase-and-publish flow with a CC0 dedication, plus the relicense clause;
    - the EU database right;
    - ToS for public submissions;
    - (low priority) residual UCUM licensing risk: R4a settled on referencing unmodified UCUM codes, which §1.3 and §2 allow;
    - whether ODbL §4.5 (Collective Database) lets the linked Open Food Facts dataset sit next to our CC0 data (ADR-011).
  - Then find a cheap, scoped consult. EFF's resources or a law-school clinic are options.
  - **Output:** `docs/legal-posture.md`.
- **R2 [ready] Hands-on competitor teardown.**
  - **Install:** KitchenCadence, RecipeSage, Paprika (export test), Mealie demo, Tandoor demo, Cooklang app, and Time To Plate (if early access is granted).
  - **Verify every ⚠️ item** in [competitor-landscape.md](competitor-landscape.md).
  - **Capture:**
    - UX patterns for focus mode, timers, and import review;
    - RecipeSage's hosting costs and donation data, if it's public.
  - **Output:** `docs/incumbent-internals.md`, in the Tactus style.
- **R3 [ready] Corpus analysis and conversion spike.** This is the most important feasibility test.
  1. **Input:**
     - the operator's Paprika export (618 recipes, in mixed states of cleanup; **needs the user to export it**);
     - the English Recipe Flow Graph corpus (`yamakata/recipe_dataset`; **local only**: license unstated, source text from Allrecipes UK);
     - about 200 recipes from the most-used sites (private, local use only).
  2. **LLM conversion:** convert to a draft L2 JSON shape and measure:
     - schema validity;
     - edge correctness **per flow-graph label**, against the corpus gold set, mapped to our edge types. Report identity and coreference edges separately (the published baseline is 12–37% recall);
     - quantity and unit accuracy vs `ingredient-parser`;
     - cost per recipe.
  3. **Intermediate-product frequency:** extract it to test the **Zipf hypothesis (G5)**. Output a ranked candidate list of canonical Products.
  4. **Failure taxonomy:** what LLMs get wrong (implicit steps, multi-output nodes, hold windows, missing equipment).
  - **Execution:**
    - Python is fine in `research/`.
    - Any LLM reachable from VS Code Chat may be used.
    - **Warn the operator when cumulative spend crosses $50.**
  - **Output:** `docs/research/conversion-spike.md` plus scripts in `research/`.
- **R4 [ready] Schema v0 and golden fixtures.**
  - Hand-author about 12 fixtures in JSON (ADR-002) that exercise every domain-model feature:
    - Thanksgiving menu (a meal as a recipe, oven conflicts, make-ahead);
    - marinated chicken (a multi-output marinade);
    - pasta with reserved pasta water and reserved sauce (split edges);
    - "sear in batches" (batching);
    - pie dough made 3 days ahead (hold window);
    - whipped cream with by-hand, stand-mixer, and blender Implementations (Products vs Implementations, yield, time vs quantity);
    - mirepoix with "4 cups chopped onion" (pre- vs post-transform measurement, conversion facts);
    - butter OR oil (choice);
    - garnish (optional);
    - a baking scale-up with pan geometry (non-linear warning);
    - an L0 raw import of the same dish as one of the above (maturity contrast);
    - a fork with an upstream update (merge).
  - **Method:**
    1. An agent drafts one or two fixtures: **whipped cream** and **pasta with reserved water and sauce** first.
    2. Iterate on their shape with the operator.
    3. Then draft the rest.
  - **Sources:** the operator's Paprika recipes, paraphrased, with provenance recorded. The Paprika export blocks this, so it's needed for R4 as well as R3.
  - **Units:** always match the source recipe's own units and locale.
  - Then derive the Zod schema from the fixtures, not the other way around.
  - Score the result with Kumbhakern et al.'s **2/1/0 coverage rubric** against Cooklang, Corel, MILK, and the Action-Graph DSL. Draw a **FODA feature diagram** (Corel's method) to audit scope.
  - Add fixtures for:
    - start-when ("when the water boils");
    - interjections ("add the garlic halfway");
    - pan reuse with residue ("cook the mushrooms in the bacon fat").
  - **Output:** `packages/recipe-schema` (including canonicalization and hashing), `fixtures/recipes/`.
- **R4a [done 2026-10-11] Schema adoption and serialization review.**
  - **Outcome:**
    - our own JSON format (adopt nothing wholesale);
    - JCS plus canonicalization rules;
    - IDs written `sha-256:<hex>`;
    - a JSON-LD context as a projection;
    - JSON-only authoring;
    - UCUM unit codes;
    - inline edges.
  - See [schema-adoption](research/schema-adoption.md), ADR-002/003, and the [domain model](domain-model.md).
  - The YAML drafts moved to `fixtures/probes-yaml/` as historical probes. Not done: a FODA feature diagram, and ideas from CWL and PDDL (both folded back into R4).
- **R4b [in progress 2026-10-11] Composition corpus and first engine pieces.** The operator can't sign off on the format until composition has been seen in practice.
  - **Corpus (about 25 recipes, mostly from the operator's library):**
    - shared children are at full L2; parents at L1+;
    - **Clusters:**
      - buttermilk: from powder, dairy-free, purchase → pancakes, biscuits, waffles, cornbread, soup;
      - pie dough: easy, flaky, gluten-free → three pies, plus whipped cream;
      - stock: chicken, beef, vegetable, purchase → risotto, soups, pan sauces;
      - a **dinner menu** on top, as a meal-as-recipe;
      - a few **intentionally complex** recipes whose sub-recipes are explicit in the prose: ChefSteps, Modernist Cuisine, Alinea, Eleven Madison Park, The Fat Duck. Library first; the operator's books or web pages otherwise; always paraphrased, with provenance.
  - **Engine pieces, in TS:**
    - `recipe-schema`: the quantity grammar, Zod, canonical hashing;
    - `engines`:
      - `core`: expand `use` nodes into the chosen Implementation;
      - `scale`: demand-driven, multi-level;
      - a combined shopping list;
      - reverse dependencies;
      - `render`.
    - This replaces the interim Python tool.
  - **Exit:** the operator reviews the expanded menu, shopping list, and reverse dependencies, then confirms or revises the notation and the composition rules.
  - **Shopping list (operator OK 2026-10-11):** each total rounds up to a whole unit of its largest contribution, with the exact need alongside.
    - **Later refinements:**
      - Product purchase units (bottle, bag, stick);
      - concrete named units, so that scaling up converts "pinches" into sensible measures;
      - merging one Product's lines across dimensions (575 g + 1½ cups buttermilk) through its conversion facts.
  - **Done (2026-10-11):**
    - `fixtures/recipes/whipped-cream.json` (3 Implementations, 3 parents);
    - `staples.json` (display names);
    - the TS packages and the `pnpm hon` CLI;
    - `fixtures/recipes/buttermilk.json`: buttermilk from powder, dairy-free, and `purchase`; 7 parents (pancakes ×2, waffles, biscuits, cornbread, soup, tortillas) plus a make-ahead dry pancake mix;
    - engine features for it:
      - `purchase: true` Implementations (one input of the produced Product; validated in `graphIssues`);
      - selection: every `use` pins its Implementation (no `any`; dangling or mismatched pins are library errors); scaling outside the pinned `applies` range is an issue; `--select` is only an authoring what-if;
      - Product `allergens` (bought form); `pnpm hon expand` prints the allergens derived from the expansion's leaves;
      - Product `conversions` (e.g. buttermilk 1 cup = 245 g, USDA FDC 170874), used only for `measured: "after"` demands; converted amounts are marked approximate and shown to the nearest ⅛;
      - optional `input` nodes now drop out of the shopping list (they didn't before);
    - 42 tests.
    - **Operator review (2026-10-11):** the powder ratios agree; substitution is one way (powder recipes can't take buttermilk); Implementation choice is authoring and every `use` must name one (frequency and stars are refactoring hints only); tag allergens present, never `x-free` (an `--avoid` selection policy was built and removed). Recorded in the fixture's `expect.resolved` and the [domain model](domain-model.md).
  - **Next (handoff):**
    1. **The pie-dough cluster,** as `fixtures/recipes/pie-dough.json`.
    - **Sources (operator's library):**
      - **Implementations:** Easy, Old-Fashioned Flaky, and Flaky & Crisp Gluten-Free pie dough;
      - **Parents:** Apple-Pecan Bourbon-Caramel Pie, Peanut Butter Pie, Lemon Chiffon Pie, plus a `use` of whipped cream where a pie calls for it.
      - Shared children go to full L2; parents to L1+.
    - **Paprika export:** `C:\Users\passp\OneDrive\Backup\Cloud\Paprika 2026-10-11.paprikarecipes` (a zip of gzipped JSON, one recipe per entry).
      - Read it in place and never copy it into the repo. A throwaway reader lives at `%TEMP%\gy-paprika\dump.py <title words>` (recreate it if `%TEMP%` was cleaned).
      - Paraphrase all prose; quantities are facts.
      - Record `sources` and per-node `provenance.spans`; list every value you estimated in `provenance.authored`.
      - Units always match the source.
      - Write split amounts as `{node}` placeholders, not literal numbers, so the prose scales.
    - **Engine features this cluster likely needs:**
      1. **Hold windows across `use`:** "pie dough made 3 days ahead" (the Product hold vs the parent's tighter hold);
      2. **Gluten-free variants:** the gluten-free dough is just another Implementation; parents pin it only if their source says so, and allergens show the difference;
      3. **Count demand** ("1 crust", "double crust") against a dough param.
    - **Then:**
      - the stock cluster (Pressure-Cooked Brown Chicken, Beef, Hearty Vegetable, purchase → risottos, soups, "…Pan Sauce" recipes); the broccoli soup's stock `choice` becomes `use`s then;
      - a dinner menu as a meal-as-recipe;
      - complex recipes (ChefSteps, Fat Duck, etc.).
    - **Workflow:**
      - `pnpm hon check`, `pnpm hon expand <impl> [--set k=v --select product=impl]`, `pnpm hon deps <product>`, `pnpm test`, `pnpm typecheck`;
      - commit with explicit paths (other sessions edit this repo); never push without the operator's OK.
- **R5 [ready, after R4] Engine prototypes**, as pure TS with golden tests:
  - `units` + `scale`: demand-driven scaling over the fixtures;
  - `schedule`: single cook, equipment lanes, oven temperature state, backward from the deadline, automatic preheat and cleaning;
  - `render`: a flat printable recipe and a sequence of focus-mode steps.
  - A CLI is enough; no UI.
  - Validate `schedule` against an **exact branch-and-bound oracle** on small fixtures (after Nakabe et al. 2021).
  - Port Peterson's metrics (critical path, branch count) into `lint`.
  - **Output:** `packages/engines` (subpath exports, ADR-004) plus a CLI that prints a timeline for each fixture.
- **R6 [later: before v1.0 offline work] Sync spike (G4).** M0 is online-only and uses plain server state.
  - Evaluate:
    - PowerSync;
    - ElectricSQL;
    - Zero;
    - Automerge/Loro;
    - hand-rolled LWW.
  - Evaluation criteria:
    - fits a shared grocery list across 2–4 devices, offline;
    - self-hostable under the AGPL;
    - works with Expo and the web;
    - fits Postgres.
  - **Output:** ADR-005 resolved.
- **R7 [ready] Product taxonomy design (G13).**
  - Draft the state algebra (base food × state descriptors), specialization, substitution, and the FDC mapping, using R3's ranked Product list.
  - **Output:** a domain-model update.
- **R8 [ready] Semantic diff/merge design.**
  - Specify the node-ID-based three-way merge, conflict classes, and interface-diff rules (compatible vs breaking).
  - **Output:** a domain-model section plus property tests in R5.
- **R9 [mostly done] Naming.**
  - **Done (2026-10-11):**
    - the name is Honest Onions (see [Branding](product-requirements.md#branding));
    - honestonions.org is registered;
    - the repo, folder, `@honestonions/*` packages and the `recipe-graph/0-draft` format id are renamed.
  - **Remaining:**
    - check trademarks in classes 9/42 and app-store collisions;
    - register the redirect and defensive domains (.com, singular .org and .app).
- **R10 [ready, after R4] Technique lexicon v0.**
  - About 150 verbs, each with parameter slots, attention-class and duration defaults, typical equipment, pre- and postconditions, and synonyms.
  - Seed it from the flow-graph Ac verbs, the UQAC action vocabulary, and the techniques that appear in R3's output.
  - License it CC BY so it can be shared.
  - **Output:** `packages/techniques` (data plus a Zod schema).
- **R11 [ready, after R4] Academic outreach.** One email each, with schema v0 and fixtures attached:
  1. **Kumbhakern/Gupta/Dey/Das (Ashoka):** co-develop the lexicon; mapping between their DSL and ours.
  2. **Yamakata/Mori:** license terms for the English corpus; offer an LLM-era benchmark.
  3. **Cole Peterson (Ramapo):** contributor interest.
  4. Later, once there is telemetry: **the NAIST Yasumoto lab.**
  - See the people table in [academic-prior-art.md](academic-prior-art.md#people-and-possible-collaborations).
- **R12 [ready, after R4] Interop outreach.** All conversations, no code sharing (ADR-014):
  1. **Cooklang:** open a spec discussion proposing optional DAG extensions (explicit edges, multi-output, Product-typed references), with a working converter as the demo.
  2. **RecipeSage maintainer:** compare hosting and donation economics; agree an import/export bridge (their JSON-LD export into our importer).

- **R13 [ready, after R4] Design essay:** "Recipes as code: Products, Implementations, and versioned recipe graphs."
  - Covers the model, the reasons behind it, what we borrowed, and open problems (G13).
  - Published alongside the public `recipe-graph` repo.

### Housekeeping
- **H1 [deferred]** Create a GitHub Project "Honest Onions", with R1–R8 and R10–R13 as issues and D1–D5 as discussion issues.
  - Do this only after **all planning stages are finished and refined**. Until then the backlog lives in this doc.
  - The repo stays private until about v1, or until an enthusiastic collaborator joins.
- **H2 [ready, when R4 lands]** Create the public `recipe-graph` repo (ADR-015).
  - Add licenses for each package (ADR-008), CLA-assistant, CONTRIBUTING.md, and a `THIRD_PARTY.md` per package (ADR-016).
  - Move `recipe-schema`, fixtures, and the lexicon there.

## Phase M0: dogfood (after Tactus cutover; depends on D1)
- Monorepo scaffold, copied from Tactus (ADR-015; no shared packages).
- Household and auth.
- Paprika import and URL import.
- LLM conversion with a review UI.
- WYSIWYG graph editor for L0–L2.
- Focus mode with the scheduler and timers.
- Grocery list.
- Online-only web client (D1). Offline arrives with the Expo apps in v1.0.
- **Exit criterion:** the operator's family cooks from Honest Onions instead of Paprika for 4 weeks.

## Phase v1.0: store launch
- Expo apps.
- Meal planner and pantry.
- Photo/OCR import.
- Nutrition.
- Forks, change requests, and upstream suggestions.
- Kitchen profiles.
- Timing telemetry (opt-in).
- Donations.

## Phase v1.x and later
- Public commons with SSR pages.
- The canonical namespace and its curation.
- Index-only crawl search (after G2).
- GitHub mirror.
- Voice and video.
- Multiple cooks.
- Everything else in the [v2+ backlog](product-requirements.md#v2-backlog-track-dont-build-in-v1).

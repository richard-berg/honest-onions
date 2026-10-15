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
  - **R4c [next, 2026-10-14] Remaining fixtures (handoffs F1–F5).** R4b covered composition (meals, choices, optional garnishes, holds and storage, residue reuse, whipped-cream methods, pie dough ahead). These close the rest of the R4 list. Same rules, conventions, and finish as the R4b handoffs below. Confirm the sources with the operator before drafting. Take the first one not marked done.
    - **F1. Pasta night** → `fixtures/recipes/pasta.json` (**drafted; operator review pending**). Candidates from the library: Spaghetti Carbonara (Cook's Illustrated, bacon; the R4 YAML probe), Cacio e Pepe (Serious Eats), Pasta all'Amatriciana (CI), Fast and Easy Pasta with Blistered Cherry Tomato Sauce (SE).
      - Exercises: reserved pasta water and reserved sauce (split edges); **start-when** ("when the water boils, add the pasta"); **finish-together** (the sauce and the pasta); **interjections** ("add the garlic for the last minute"). Control edges and interjections are *Settled* in the domain model but unused in fixtures so far; `in` items already allow `interject`.
    - **F2. Marinades and braises** → `fixtures/recipes/marinade.json`. Candidates: Thai-Style Marinated Flank Steak and Herb Salad (SE; part of the marinade becomes the dressing), Stuffed Flank Steak with Teriyaki Glaze plus Basic Teriyaki Sauce (SE), Chili con Carne or Catalan-Style Beef Stew (CI; sear in batches), Ajitsuke Tamago (SE; days in the marinade).
      - Exercises: a **multi-output marinade** (meat, plus the used marinade boiled into a sauce, or a reserved share); **sear in batches** (a batched duration: capacity per batch, time per batch); **"4 cups chopped onion"** (measured after the transform, with an FDC count-to-volume fact for onions).
      - **Drafted 2026-10-15:** the operator selected Thai-Style Marinated Flank Steak and Herb Salad plus Chili con Carne. The fixture demonstrates a clean reserved marinade output, skillet batch capacity and per-batch timing, and an approximate FDC onion conversion. Recipe quantities and timings are fixture-authored pending source verification and operator review.
    - **F3. Baking scale-up with pan geometry** → `fixtures/recipes/baking.json` (**drafted 2026-10-15; operator review pending**). Starts from the cornbread's 10-inch skillet and adds BraveTart's Devil's Food Cake.
      - Exercises: pan size as equipment geometry; scaling by pan area; a **non-linear warning** when the scale doesn't fit the pan (bake time and depth change). Never a silent switch of pan.
      - The pure scale helper calculates exact round-pan area ratios and warns when requested batter scale differs; it does not estimate a safe maximum fill or change bake time.
    - **F4. An L0 raw import** → `fixtures/recipes/raw.json`: the flaky buttermilk biscuits again, as an L0 chain (ordered ops, unparsed ingredient lines).
      - Exercises: maturity levels (L0–L3) in the schema; lints that suggest the upgrade to L1 and L2; what expansion, scaling, and the shopping list do with an L0 recipe (refuse, or pass lines through).
      - **Drafted 2026-10-15:** the biscuit card is an L0 raw import with paraphrased ingredient lines and an ordered step chain. Maturity suggestions point to L1 ingredient parsing and L2 graph/time/equipment modeling; expansion refuses L0, so no scaled or quantified shopping list is implied. Operator review pending.
    - **F5. A fork with an upstream update** → needs R8 (diff/merge design) first. Deferred until then.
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
      - Product purchase units (bottle, bag, stick): started in H3 (butter in pounds or sticks);
      - concrete named units, so that scaling up converts "pinches" into sensible measures;
      - merging one Product's lines across dimensions (575 g + 1½ cups buttermilk) through its conversion facts (done in H3; the merged total is marked approximate).
  - **Done (2026-10-11):**
    - `fixtures/recipes/whipped-cream.json` (3 Implementations, 3 parents);
    - `staples.json` (display names);
    - the TS packages and the `pnpm hon` CLI;
    - `fixtures/recipes/buttermilk.json`: buttermilk from powder and dairy-free, plus `buy` pins; 7 parents (pancakes ×2, waffles, biscuits, cornbread, soup, tortillas) plus a make-ahead dry pancake mix;
    - engine features for it:
      - purchases (first as `purchase: true` Implementations; since H1, `buy` pins);
      - selection: every `use` pins its Implementation (no `any`; dangling or mismatched pins are library errors); scaling outside the pinned `applies` range is an issue; `--select` is only an authoring what-if;
      - Product `allergens` (bought form); `pnpm hon expand` prints the allergens derived from the expansion's leaves;
      - Product `conversions` (e.g. buttermilk 1 cup = 245 g, USDA FDC 170874), used only for `measured: "after"` demands; converted amounts are marked approximate and shown to the nearest ⅛;
      - optional `input` nodes now drop out of the shopping list (they didn't before);
    - 42 tests.
    - **Operator review (2026-10-11):** the powder ratios agree; substitution is one way (powder recipes can't take buttermilk); Implementation choice is authoring and every `use` must name one (frequency and stars are refactoring hints only); tag allergens present, never `x-free` (an `--avoid` selection policy was built and removed). Recorded in the fixture's `expect.resolved` and the [domain model](domain-model.md).
  - **Next: four handoffs (H1–H4), one agent each, in order.** Take the first one not marked done; mark it done (with a short outcome) in this list when you finish. H3 needs H1 and H2; H4 needs H2.
    - **Rules for every handoff:**
      - **Paprika export:** `C:\Users\passp\OneDrive\Backup\Cloud\Paprika 2026-10-11.paprikarecipes` is a zip of gzipped JSON, one recipe per entry, with keys `name`, `source`, `source_url`, `servings`, `ingredients`, `directions`, `notes`. Read it in place and never copy it (or any recipe text) into the repo. Throwaway readers may live in `%TEMP%\gy-paprika\` (`dump.py <title words>` prints whole recipes; `titles.py <regex> [ingredient-regex]` lists titles); recreate them if `%TEMP%` was cleaned.
      - **Fixture conventions** (copy `fixtures/recipes/buttermilk.json`):
        - paraphrase all prose; quantities are facts; units always match the source;
        - record `sources` plus per-node `provenance.spans`, and list every value you estimated in `provenance.authored`;
        - write split amounts as `{node}` placeholders, not literal numbers, so the prose scales;
        - shared children at full L2 (edges, times, equipment), parents at L1+;
        - verify any conversion fact (density, per-count weight) against USDA FDC (the API works with `api_key=DEMO_KEY`); new staples go in `staples.json` with `allergens` for their bought form.
      - **Operator rules (settled 2026-10-11; see the [domain model](domain-model.md)):**
        - every `use` pins a recipe or `buy`, whichever the source implies; a source that just says "X" pins `buy`. There is no `any`, and no engine ranking. Write demands in the Product's unit, never "n recipe";
        - substitution is one way (buttermilk can come from powder + water, never the reverse);
        - tag the allergens a recipe has, never `x-free`;
        - scaling outside a pinned Implementation's `applies` range is an issue, never a silent switch.
      - **Workflow:** `pnpm hon check`, `pnpm hon expand <impl> [--set k=v --select product=impl --choose path=opt --optional]`, `pnpm hon review <impl>` (menus), `pnpm hon deps <product>`, `pnpm test`, `pnpm typecheck`. Engine changes go in `packages/engines` with tests; schema changes in `packages/recipe-schema`. If the content of `chocolate-pots-de-creme` changes, recompute its hash independently (the Python check: sorted-key compact JSON, SHA-256) before updating the test.
      - **Finish:** put open questions for the operator in the fixture's `expect.open`, update this handoff list and the domain model (*Proposed* for new notation), and commit with explicit paths (other sessions edit this repo). Never push without the operator's OK.
    - **H1. Pie-dough and crust cluster** → `fixtures/recipes/pie-dough.json`. **Done 2026-10-11; operator reviewed** (answers in the fixture's `expect.resolved`; what's left in `expect.open` belongs to H3).
      - **Outcome:**
        - Products by role plus state: `pie-dough` (`{crust}`; hold fridge 2 d, authored) and `pie-shell-baked` (`{shell}`); no crumb-crust Product (the author's call). Plus `sugar-toasted` (a byproduct) and three pie Products.
        - 10 Implementations: three doughs (Easy, Old-Fashioned, gluten-free), three shells (graham crumb and cocoa crumb, extracted; blind-baked from the flaky dough, which also yields toasted sugar), and four pies (two apple pies pinned to Easy, in crusts; lemon chiffon and peanut butter pinned to their crumb crusts; PB folds in stiff whipped cream; lemon chiffon's serving cream is plain optional nodes).
        - Engine: pins are a recipe (optional version lock) or `buy` (optional SKU), replacing `purchase` Implementations; optional `use`s and optional ops (pass-through); byproduct output ports; reverse deps follow pins and show the first pin; the library rejects a hold that loosens the Product's. 52 tests.
        - Operator review: no `{recipe}` unit (write Product units); Product identity and source corrections are author decisions; buying is a pin, not an Implementation; a composition like "store-bought whipped cream plus sugar" is part of the recipe, not a pin.
        - Multiple outputs per use: one `use` of 2 crusts with split edges (1 crust, then the rest) works. Two parents sharing one batch does not; that is H3's batching.
        - Holds recorded (Product, op, and output) with `expect.schedule` cases; the scheduler is R5.
      - **Sources** (Serious Eats unless noted):
        - doughs: Easy Pie Dough; Old-Fashioned Flaky Pie Dough; Flaky and Crisp Gluten-Free Pie Crust. All yield "2 single crusts or 1 double crust" for a 9-inch pie;
        - parents of the doughs: Apple-Pecan Bourbon-Caramel Pie ("1 recipe Easy Pie Dough"); Gooey Apple Pie ("1 recipe easy pie dough");
        - crumb-crust pies: Lemon Chiffon Pie (Cook's Illustrated; graham-cracker crust; "serve with lightly sweetened whipped cream"); Peanut Butter Pie (NYT Cooking; cocoa crumb crust; folds stiff whipped cream into the filling).
      - **Modeling questions to settle, then record:**
        - Product identity: is "pie dough" (unbaked) one Product, with "pie shell, blind-baked" and "crumb crust" as others? Use the role-plus-state rule in the domain model. Extract the two inline crumb crusts as Implementations of whatever Product you choose.
        - Peanut Butter Pie's folded-in whipped cream is a `use` of `whipped-cream` (stiff), pinned to the electric mixer (the source says so); Lemon Chiffon's serving cream is an optional `use` (soft, sweetened).
        - The Old-Fashioned and gluten-free doughs have no parents that pin them. That's fine: they are valid Implementations for authoring what-ifs (`--select`). Check that `deps` and allergens show the difference (gluten, wheat).
      - **Engine features this likely needs:**
        1. **Count demand in recipe units:** "1 recipe", "1 double crust" vs a dough that yields "2 single crusts". Probably named units on the Product (`{crust}`), with a double crust = 2.
        2. **Holds across `use`:** dough made days ahead (Product hold) vs the parent's tighter hold; the scheduler is R5, so just record holds and add `expect.schedule` cases.
        3. **Multiple outputs per use:** a 2-crust dough feeding a double-crust pie (one `use`, both crusts) vs two single-crust pies (two parents, one batch). Record which you support; batching across parents belongs to H3.
    - **H2. Stock cluster** → `fixtures/recipes/stock.json`. **Done 2026-10-11; operator reviewed 2026-10-13** (answers in the fixture's `expect.resolved` and the [domain model](domain-model.md): *Subtypes*, *Choices*, *Storage*).
      - **Outcome:**
        - Products: chicken, beef, and vegetable stock (moved out of `staples.json`) with FDC densities (240 g per cup for chicken and beef; FDC's carton figure for vegetable broth). Subtypes via `is_a`: low-sodium chicken and vegetable stock (bought), brown chicken and brown beef stock (the ChefSteps recipes). Plus `demi-glace-beef`, the byproduct `mushrooms-rehydrated`, and five dish Products.
        - 9 Implementations: three stocks (ChefSteps chicken and beef in grams, Serious Eats vegetable in quarts, with a mushroom byproduct port), beef demi-glace, and five parents (Perfect Risotto, which also folds in stiff whipped cream; corn and butternut pressure-cooker risottos; chicken with bourbon-mustard pan sauce; French onion soup with chicken and beef broth).
        - Choices: where a source says "homemade or store-bought", the parent offers both as options of a `choice` (bought by default; the demi-glace defaults to homemade). Corn risotto and the broccoli soup cross chicken or vegetable with homemade or bought (four options).
        - The demi-glace's homemade amount is corrected to 1300 g (the source's "0.25 recipe", 750 g, disagreed with its 1.3 L and its yield).
        - Engine:
          - choice options can be pinned `use`s;
          - subtypes (`is_a`): the pin rule, inherited facts and storage, unioned allergens;
          - decisions resolved by a parent's `choose`, then the cook's `--choose`, then saved preferences (`--prefs`), then the default, each recorded with who made it (`Expansion.decisions`); optional nodes are yes/no decisions;
          - `storage` per condition with `enter`/`exit` steps replaces `hold` on Products, outputs, and ops (a `use` keeps `hold` to tighten it); output `conversions` override the Product's.
          - 66 tests.
        - The vegetable stock's cool and chill steps became its fridge entry's `enter` step.
        - Lint cases: a source unit error (corn risotto's butter), the demi-glace's source quantity, the unconsumed mushroom byproduct, spent beef, an unskimmed fat cap, kept leek whites.
      - **Sources:**
        - stocks: Pressure-Cooked Brown Chicken Stock (ChefSteps, 3000 g); Pressure-Cooked Beef Stock (ChefSteps, 3000 g); Hearty Vegetable Stock (Vegan) (Serious Eats, about 2 qt); store-bought stock is a `buy` pin;
        - parents, pick about six: Perfect Risotto (1 qt chicken broth); Pressure Cooker Corn Risotto ("chicken or vegetable stock"); Pressure Cooker Butternut Squash Risotto with Frizzled Sage and Brown Butter (vegetable broth, divided); Chicken Breasts with Bourbon-Mustard Pan Sauce; French Onion Soup (Cook's Illustrated; chicken *and* beef broth); Beef Demi-Glace (ChefSteps; "0.25 recipe Beef Stock, or 1.3 L store-bought stock");
        - re-pin the broccoli soup in `buttermilk.json`: its stock `choice` becomes a choice between `use`s.
      - **Modeling questions:**
        - "Stock" vs "broth" vs "low-sodium broth": one Product or several? A source's "chicken or vegetable stock" is an author-level choice between two `use`s (choice options can't be `use`s yet; add that).
        - Units: ChefSteps works in grams, Serious Eats in quarts, so stock needs a density fact (FDC).
        - Beef Demi-Glace states its own fallback ("0.25 recipe Beef Stock, or 1.3 L store-bought"). Model it as a choice of two `use`s, one pinned to the beef stock recipe (written 750 g, a quarter of 3000 g) and one pinned `buy` (1.3 L), which also checks that the two amounts agree through stock's density.
      - **Engine features this likely needs:**
        1. **`choice` options that are `use`s**, each pinned, with a per-option quantity.
        2. **Demand in grams** against a stock that yields 3000 g (the source's "0.25 recipe", converted by the author).
        3. **Byproducts:** stock yields cooked meat or fat that nothing consumes; add a lint case.
    - **H3. Dinner menu (R4b exit)** → `fixtures/recipes/menu.json`. Needs H1 and H2. **Done 2026-10-13; operator reviewed 2026-10-14** (R4b exit met: notation and composition rules confirmed or revised in the review; run `pnpm hon review menu-fall-dinner`; answers in the fixture's `expect.resolved`, deferred items in `expect.open`). H4 is deferred.
      - **Outcome:**
        - Menu (operator, 2026-10-13): roasted broccoli soup; Perfect Risotto with flaky buttermilk biscuits; apple-pecan pie with whipped cream; 6 guests. One Implementation, `menu-fall-dinner`, has one output per dish (operator 2026-10-14: no course hierarchy); its nodes `use` the four dishes and a `choice` of whipped-cream methods, and its only step plates the pie with the cream.
        - Portions, three ways (operator: a Product default that the menu can override): the apple pie's serving fact (`8 {serving} = 1 {pie}`, from the source); the soup at 1 cup per guest, written in its own unit, over its authored 1½-cup serving; the risotto in its recipe's own `{serving}`. Menu amounts are per-guest rates (`"1 [cup_us] per {guest}"`; operator 2026-10-14: real data over notes). The pie's whole-pie surplus is a `leftover_pie` output.
        - Perfect Risotto now offers the unsalted homemade brown stock as a `choice` (an author's call; bought stays the default), so the menu's `choose` gives the soup and the risotto homemade stock.
        - Engine:
          - **shared batches:** uses with the same pinned recipe, version, port, measure, state, and resolved choices (and no `bind`) are made once at the summed demand; each use becomes a portion node with its own edge. Recorded as a decision (`batch:<impl>` = together | separate) that the cook can override. Nested batches settle by re-expansion. The menu's stock: about 2304 g of the 3000 g recipe for 0.9 qt + 1½ qt. Along a progressive state the batch is split (operator 2026-10-14): one mixer batch of cream goes to soft, the pie's share comes out, the rest goes stiff for the risotto;
          - **whole batches:** a param may declare `step`; every pie declares `1 {pie}` (operator 2026-10-14: only bake whole pies). A parent's demand or a cook's `--set` rounds up, and the expansion shows what's made (6 servings → 1 pie; 10 guests → 2 pies and the whole dough batch). Stock declares none and scales exactly;
          - choice options that are uses may `bind` the parent's inputs (the menu's sugar into the cream's open sweetener);
          - the shopping list merges one Product's measures across dimensions through its conversion facts (butter: sticks, tablespoons, cups; FDC stick and cup facts in `staples.json`);
          - `pnpm hon review <impl>`: the expansion, the merged shopping list, allergens per output (traced back through data edges, so a shared batch counts toward every dish it feeds), and reverse deps of the sub-recipe Products that outputs share.
          - rates: any recipe amount may be `<quantity> per {unit}` of a param, multiplied by the param's value; a whole step's surplus is reported in the parent's units;
          - purchase units: butter totals in pounds or sticks (the biggest that wastes at most one stick), not 45 tbsp;
          - serving facts on every dish Product (operator 2026-10-14); the library flags a Product counted in `{serving}` without one;
          - 80 tests.
      - **Goal:** one meal as an Implementation whose nodes `use` the dishes, for the operator to review. This closes R4b: the operator confirms or revises the notation and the composition rules.
      - **Suggested menu** (confirm with the operator first): Creamy Roasted Broccoli Soup with Buttermilk (homemade stock) → Chicken Breasts with a pan sauce (same stock) plus Flaky Buttermilk Biscuits → Apple-Pecan Bourbon-Caramel Pie with whipped cream. That shares stock, buttermilk, butter, and cream across courses.
      - **Modeling questions:**
        - The menu's param is guests; each course scales to it. Courses have different yield units (soup in cups, biscuits in count), so the menu needs per-guest portions per course, or per-course `use` quantities written per guest.
        - Shared sub-recipes: two courses that pin the same stock Implementation. Make it once in a combined batch (needs a merge pass in expansion) or twice? Since H2, the menu can fix each course's stock choice to homemade with `choose` on its `use`, or a saved preference can.
      - **Engine features this likely needs:**
        1. **Batching shared sub-recipes** across a menu (same Implementation, compatible state): one batch, summed demand, split edges.
        2. **Shopping-list merge across dimensions** through Product conversion facts (575 g + 1½ cups buttermilk).
        3. **Review output:** a `pnpm hon` view the operator can read in one pass: the expanded menu, the combined shopping list, allergens per course, and `deps` for each shared Product.
    - **H4. Complex recipes** → `fixtures/recipes/complex.json`. Needs H2 (beef stock). **Deferred 2026-10-14:** the operator has to scan the book recipes first.
      - **Goal:** stress-test depth and fan-in with sources whose sub-recipes are explicit in the text.
      - **Sources (ChefSteps unless noted):**
        - a three-level chain: Boeuf Bourguignon → Beef Demi-Glace (H2) → Pressure-Cooked Beef Stock, plus Scallion Ash and Baby Root Vegetables;
        - fan-in: Poutine (Modern) → Beef Demi-Glace + Cheddar Cheese Sauce + Thin-Cut French Fries (Demi-Glace is shared with Bourguignon);
        - many components: Duck Breast, Beet, and Chocolate (Pickled Beets, Roasted Beets, Duck Breast 135 °F and Duck Skin Crumble); Beet-Caviar Blini (Buckwheat Blini + Beet Fluid Gel, both in the library);
        - books (private library; paraphrase only, provenance `private-source`): Alinea p. 280, Savory Granola plus Cherry Sauce (veal stock); Fat Duck, Red Cabbage Gazpacho with Mustard Ice Cream (transcribed on a blog; trace the original book page);
        - Modernist Cuisine at Home: Pressure-Cooked Polenta (Toasted Corn Stock).
      - **Note:** several referenced sub-recipes (Scallion Ash, Cheddar Cheese Sauce, Thin-Cut French Fries, Pickled Beets, Toasted Corn Stock) aren't in the library. Fetch the source pages if they're public, paraphrase them, and record provenance; otherwise pin `buy` placeholders and list them in `expect.open`.
      - **Engine features this likely needs:**
        1. depth beyond 3 and fan-in (the same sub-recipe used twice in one tree);
        2. sub-recipes in grams scaled from servings (ChefSteps works in grams throughout);
        3. a lint for a sub-recipe made but only partly consumed (the leftover demi-glace).
- **R5 [ready, after R4] Engine prototypes**, as pure TS with golden tests:
  - `units` + `scale`: demand-driven scaling over the fixtures;
  - `schedule`: single cook, equipment lanes, oven temperature state, backward from the deadline, automatic preheat and cleaning;
    - and automatic bridging to required states: e.g. pie dough must be 65-70 °F when rolled, so the scheduler picks "roll at once" or "fridge, then temper on the counter" from the deadline (domain model, *Required states, not timings*; `pie-dough.json` `expect.schedule`);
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

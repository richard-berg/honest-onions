# Honest Onions — fixture authoring guide

Shared Products, Techniques and EquipmentTypes have [permanent IDs](../registry/README.md). Use the checked ID for every typed reference, including state targets and storage steps. Keep local node, port and equipment slot names readable.

How agents and the operator write and change the golden fixtures in `fixtures/recipes/`. These rules were the shared "rules for every handoff" in the R4b/R4c roadmap. Issues that touch fixtures link here instead of repeating them.

## Sources
- **Private sources** stay outside the repo, in the operator's private folder (written `<private>` below) and Paprika export. Ask the operator for their paths.
- **Paprika export:** the `.paprikarecipes` file (2026-10-11) is a zip of gzipped JSON, one recipe per entry, with keys `name`, `source`, `source_url`, `servings`, `ingredients`, `directions`, `notes`.
  - Read it in place. Never copy it, or any recipe text, into the repo.
  - Throwaway readers may live in `%TEMP%\gy-paprika\`: `dump.py <title words>` prints whole recipes, and `titles.py <regex> [ingredient-regex]` lists titles. Durable copies of these and the other helpers below (plus the book-scan `extract.py`, `render.py`, and `TRANSCRIBE-SPEC.txt`) are in `<private>\tools\`; copy them back if `%TEMP%` was cleaned.
  - An `audit.py <fixtures dir>` reader there flags durations, oven temperatures, interjections, and input quantities whose numbers don't appear in the cited source text and aren't in `provenance.authored`. Expect false positives (a preheat in an earlier step, "an hour", a sum like 1 + 2 min); each hit needs a look. It can't catch a made-up number that happens to appear elsewhere in the step.
  - `audit.py` reads three kinds of source, chosen by `via`: `paprika-export`; `Internet Archive capture <timestamp>` with a chefsteps.com `url` (the saved copy below); and `book-scan <slug>` (that folder's `transcript.txt`). Their shared readers are in `cslib.py`.
- **ChefSteps pages missing from Paprika:** chefsteps.com now hides recipe content from anonymous visitors (`isContentLimited`). The Wayback Machine's 2013–2015 snapshots embed the full activity JSON in the HTML, and a few `api/v0/activities/<slug>` JSONs are archived too.
  - Saved copies live in `<private>\web-sources\chefsteps\`. Cite the Wayback URL with its timestamp, since that version may differ from today's page.
  - `%TEMP%\gy-paprika\csdump.py [slug words]` prints them in the same shape as `dump.py`, with steps numbered for `step N` spans.
- **Confirm the sources with the operator** before drafting a new fixture.
- Book recipes (private library) are paraphrased only, with provenance `private-source`.
  - Page extracts live in `<private>\book-scans\`: one folder per dish with a page-range PDF, per-page PNGs, and a text-layer dump where the PDF has one. `manifest.json` gives the book, ISBN, source PDF, and PDF and printed pages. Never copy them into the repo.
  - Each folder also has a `transcript.txt`: a verbatim, private transcription with `[page: …]` markers, `## component` sections, uncertain readings flagged `[?]`, and closing TRANSCRIBER NOTES (cross-references outside the packet, oddities). The operator has the physical books and resolves the `[?]` flags.
  - *Proposed:* a book source is `{ "via": "book-scan <slug>", "license_status": "private-source" }`, with publisher, ISBN, and printed pages. A node cites a section as `"<source id> § <component heading>"`, since books don't number their steps.
    - A book that does number its steps (Modernist Cuisine at Home) is cited by them, `"<source id> step N"` (#126). When one packet holds several recipes, each gets its own source, and `audit.py` narrows the transcript to the `# ` block whose title matches the source's.
  - The operator makes the page extracts. Most pages are image scans, so read the PNGs. `%TEMP%\gy-books\crop.py <slug> <pdf-page> x0 y0 x1 y1 [width]` renders a zoomed region.

## Fixture conventions
Copy the shape of `fixtures/recipes/buttermilk.json`.
- **Prose and facts:**
  - Paraphrase all prose. Quantities are facts.
  - Units always match the source's own units and locale.
- **Provenance:**
  - Record `sources` and per-node `provenance.spans`.
  - List every value you estimated in `provenance.authored`, including small ones (a 1-minute "serve" step). A span says which step a node paraphrases; it doesn't vouch for numbers the step doesn't give.
- **Ingredient-line prep** (*Proposed*, [#558](https://github.com/richard-berg/honest-onions/issues/558); domain model › *Ingredient-line prep*): work the cook does at home ("chopped", "softened") is an op that cites the ingredient line, not `prep`. `prep` keeps the bought state and descriptions.
- **Split amounts:** write them as `{node}` placeholders, not literal numbers, so the prose scales.
- **Maturity:** shared children are at full L2 (edges, times, equipment); parents are at L1 or above.
- **Equipment for the scheduler:**
  - By default each op that uses a slot takes all of it, `count` included. When ops use pans separately (one sheet each, side by side in the oven), give each pan its own slot.
  - *Experimental* (#22). For equal portions that may use the same vessels in two rounds, see `baking.json`. Its slot keeps `"count": "3"` and declares `"two_rounds": { "first": "bake", "last": "cool", "counts": ["2", "1"] }`. The two positive whole counts must sum to the slot count. Only those two consecutive passive ops use the slot. Each takes a single whole input and has a written duration. The first draws from a single preparation with an explicit positive as-made limit. A single consumer takes the entire result of the last step. The prototype supports a single vessel type, without substitutes, controls, service assignments, effects or separate storage on the repeated steps. Unsupported declarations leave the ordinary equipment requirement in force. The same slot is reused immediately, so use this only where no intervening cleaning or other work is required.
  - Give each oven step its temperature in `settings`; a step that changes it (preheat, "lower the oven") also has `effects`. The scheduler adds a preheat only where no step sets the temperature (domain model › *Equipment state › Oven state*).
- **Conversion facts:** verify every one (density, per-count weight) against USDA FoodData Central. The API works with `api_key=DEMO_KEY`.
- **New staples:** they go in `staples.json`, with `allergens` for their bought form.

An input may supply a whole draw in each of several mutually exclusive methods. The `double-use` rule checks draws that can occur together, including those inside nested choices and options that are off by default.

## Histories
*Proposed* (#48). `fixtures/history/` holds Versions with parents and Locks, for the diff and merge engines (`HistoryFixture` in `recipe-schema`). Parents and Lock entries are content ids, so editing one Version changes the ids of every Version that names it: recompute them with `versionId()`. `fork-with-upstream.json` is original content.

## Operator rules
These were settled 2026-10-11; see the [domain model](domain-model.md).
- **Pins:**
  - Every `use` pins a recipe or `buy`, whichever the source implies. A source that just says "X" pins `buy`.
  - There is no `any`, and no engine ranking.
  - Write demands in the Product's unit, never "n recipe".
- **Substitution is one way:** buttermilk can come from powder plus water, never the reverse.
- **Allergens:** tag the allergens a recipe has, never `x-free`.
- **Scaling:** scaling outside a pinned Implementation's `applies` range is an issue, never a silent switch.

## Workflow
- **Commands:**
  - `pnpm hon check` validates every fixture: strict JSON, schema, canonical rules, graph, equipment types (each slot's type must be in `packages/reference-data/equipment-types.json`, by checked ID after resolving any alias; add a type or alias there rather than inventing one), and the lint rules (`double-use`, `impossible-control`, `unconsumed-port`, `unconsumed-rest`, `equivalent-mismatch`, `split-overdraw`, `partly-consumed`, `oven-temperature-missing`). A lint finding fails the check unless the fixture records it in `expect.lint` as intended (`{ "rule", "at", "suggest" }`). `show`, `expand`, and `review` print the findings for the recipes they touch, as warnings.
  - **Proposed authoring hints (#40).** Call `refactorSuggestions(impl, lib, lexicon)` from `@honestonions/engines/lint` to review possible changes in node order. The hints use Product facts, Technique postconditions, recipe edges and a few English phrases. They are opt-in and do not affect `pnpm hon check`.
    - `hidden-sub-recipe` matches a single preparation (including shared prep on plain choices of one Product) or a single declared Product state to a unique Technique postcondition. It can also recognize a single, unconditional preparation step on a whole ingredient. It suggests extractions such as separating eggs or making a blind-baked shell. The author chooses whether to extract and how to pin it.
    - `hidden-byproduct` looks for a part explicitly kept for another use or fat that might be skimmed from chilled stock. The author decides whether to add an output.
    - `child-input-narrowing` compares a pinned use's note with a child input. The note may name a subtype by slug or qualify a nut milk with a particular nut and sweetness.
    - `refactor-inline-split` recognizes a pinned recipe that mixes powder and water. When `inlineWithLineage` can inline it without leaving step text with stale references, the optional `patch` contains that preview and its lineage. Routing ingredients to different steps remains an author decision.
  - `pnpm hon schedule <impl> --serve-by HH:MM` prints a timeline in the sample kitchen; use it to check a fixture's `expect.schedule` cases (golden ones are asserted in `packages/engines/test/schedule.test.ts`).
  - Use [choices](spec/recipe-graph-2.md#9-choices) for cook decisions. Select the private nodes and specify what continues when the work is omitted. For every `per` duration mark one draw with `"timing": true` and declare the measured output of any preceding preparation.
  - `pnpm hon expand <impl> [--set k=v --select product=impl --choose path=opt]`.
  - `pnpm hon review <impl>`, for menus.
  - Run `pnpm hon lint [impl]` for one recipe or the whole library. It groups findings by recipe and marks those recorded in `expect.lint`. For L0 imports it also shows how to reach L1 and L2. These suggestions do not affect `pnpm hon check`. The lint command never fails on findings.
  - `pnpm hon deps <product>`.
  - `pnpm hon metrics [impl]`: critical path, step, branch, and ingredient counts, and Peterson's complexity score, at the recipe's defaults (informational; no rule fails on them). Each recipe also lists the timeline's notes that bear on its critical path (control edges it ignores, durations that fall back), and the expansion's issues, which fail the command as they fail `expand`.
  - `pnpm verify`: typecheck, lint, tests, `hon check`, and formatting in one run, listing changed golden files first.
- **Where changes go:**
  - Engine changes go in `packages/engines`, with tests.
  - Schema changes go in `packages/recipe-schema`; then run `pnpm schema`, since a test fails while the checked-in JSON Schema (`packages/recipe-schema/schema/recipe-graph-2.schema.json`) is stale.
- **Hash check:** if the content of `chocolate-pots-de-creme` changes, recompute its hash independently before updating the test. The Python check is sorted-key compact JSON, then SHA-256.
- **Windows:** see the dev-box notes in [AGENTS.md](../AGENTS.md).

## Finish
- **Open questions:** put the operator's open questions in the fixture's `expect.open`. Record the operator's answers in `expect.resolved`.
- **Docs:** update the [domain model](domain-model.md). Mark new notation *Proposed* until the operator ratifies it.
- **Issue:** update the issue with a short outcome. Commit with explicit paths, since other sessions edit this repo.
- **Pushing:** never push without the operator's OK.

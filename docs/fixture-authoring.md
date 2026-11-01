# Honest Onions — fixture authoring guide

How agents and the operator write and change the golden fixtures in `fixtures/recipes/`. These rules were the shared "rules for every handoff" in the R4b/R4c roadmap. Issues that touch fixtures link here instead of repeating them.

## Sources
- **Paprika export:** `C:\Users\passp\OneDrive\Backup\Cloud\Paprika 2026-10-11.paprikarecipes` is a zip of gzipped JSON, one recipe per entry, with keys `name`, `source`, `source_url`, `servings`, `ingredients`, `directions`, `notes`.
  - Read it in place. Never copy it, or any recipe text, into the repo.
  - Throwaway readers may live in `%TEMP%\gy-paprika\`: `dump.py <title words>` prints whole recipes, and `titles.py <regex> [ingredient-regex]` lists titles. Recreate them if `%TEMP%` was cleaned.
  - An `audit.py <fixtures dir>` reader there flags durations, oven temperatures, interjections, and input quantities whose numbers don't appear in the cited source text and aren't in `provenance.authored`. Expect false positives (a preheat in an earlier step, "an hour", a sum like 1 + 2 min); each hit needs a look. It can't catch a made-up number that happens to appear elsewhere in the step.
- **Confirm the sources with the operator** before drafting a new fixture.
- Book recipes (private library) are paraphrased only, with provenance `private-source`.
  - Page extracts live in `C:\Users\passp\honest-onions-private\book-scans\`: one folder per dish with a page-range PDF, per-page PNGs, and a text-layer dump where the PDF has one. `manifest.json` gives the book, ISBN, source PDF, and PDF and printed pages. Never copy them into the repo.
  - The full books are PDFs in the operator's Calibre library under `\\zecora\Media\media\books\library\`. Extract with PyMuPDF; most pages are image scans, so read the PNGs.

## Fixture conventions
Copy the shape of `fixtures/recipes/buttermilk.json`.
- **Prose and facts:**
  - Paraphrase all prose. Quantities are facts.
  - Units always match the source's own units and locale.
- **Provenance:**
  - Record `sources` and per-node `provenance.spans`.
  - List every value you estimated in `provenance.authored`, including small ones (a 1-minute "serve" step). A span says which step a node paraphrases; it doesn't vouch for numbers the step doesn't give.
- **Split amounts:** write them as `{node}` placeholders, not literal numbers, so the prose scales.
- **Maturity:** shared children are at full L2 (edges, times, equipment); parents are at L1 or above.
- **Equipment for the scheduler:**
  - Each op that uses a slot takes all of it, `count` included. When ops use pans separately (one sheet each, side by side in the oven), give each pan its own slot.
  - Give each oven step its temperature in `settings`; a step that changes it (preheat, "lower the oven") also has `effects`. The scheduler adds a preheat only where no step sets the temperature (domain model › *Equipment state › Oven state*).
- **Conversion facts:** verify every one (density, per-count weight) against USDA FoodData Central. The API works with `api_key=DEMO_KEY`.
- **New staples:** they go in `staples.json`, with `allergens` for their bought form.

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
  - `pnpm hon check` validates every fixture: strict JSON, schema, canonical rules, graph, equipment types (each slot's type must be in `packages/reference-data/equipment-types.json`, by id or alias; add a type or alias there rather than inventing one), and the lint rules (`double-use`, `impossible-control`, `unconsumed-port`, `unconsumed-rest`, `equivalent-mismatch`). A lint finding fails the check unless the fixture records it in `expect.lint` as intended (`{ "rule", "at", "suggest" }`). `show`, `expand`, and `review` print the findings for the recipes they touch, as warnings.
  - `pnpm hon schedule <impl> --serve-by HH:MM` prints a timeline in the sample kitchen; use it to check a fixture's `expect.schedule` cases (golden ones are asserted in `packages/engines/test/schedule.test.ts`).
  - `pnpm hon expand <impl> [--set k=v --select product=impl --choose path=opt --optional]`.
  - `pnpm hon review <impl>`, for menus.
  - `pnpm hon deps <product>`.
  - `pnpm test` and `pnpm typecheck`.
- **Where changes go:**
  - Engine changes go in `packages/engines`, with tests.
  - Schema changes go in `packages/recipe-schema`.
- **Hash check:** if the content of `chocolate-pots-de-creme` changes, recompute its hash independently before updating the test. The Python check is sorted-key compact JSON, then SHA-256.
- **Windows:** see the dev-box notes in [AGENTS.md](../AGENTS.md).

## Finish
- **Open questions:** put the operator's open questions in the fixture's `expect.open`. Record the operator's answers in `expect.resolved`.
- **Docs:** update the [domain model](domain-model.md). Mark new notation *Proposed* until the operator ratifies it.
- **Issue:** update the issue with a short outcome. Commit with explicit paths, since other sessions edit this repo.
- **Pushing:** never push without the operator's OK.

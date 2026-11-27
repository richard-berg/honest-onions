---
name: honest-onions-engine
description: "Checklist for adding or changing an engine rule in packages/engines (core, scale, schedule, lint, render) with its golden tests. Read when a brief changes how recipes expand, scale, schedule, lint, or render."
---

# Change an engine rule

Read `.agents/skills/honest-onions-domain/SKILL.md` first. Then:

1. **Find the one place the rule lives.** The domain skill's table names it. Change that function; never add a second version of the rule somewhere else. If the rule seems to need two places, stop and ask.
2. **Respect the folders** (`scripts/boundaries.test.ts` enforces them):
   - `core` (library, graph, expand, allergens, equipment) imports no other engine folder;
   - `scale` imports `core`; `schedule` and `lint` import `core`; `render` imports `core` and `scale`;
   - only `src/cli.ts` does I/O. Engines take reference data (equipment types, kitchens) as arguments.
3. **Keep it pure and deterministic.** No `Date`, `Math.random`, `process`, `console`, `fetch`, or timers. Amounts are `Rational`, never floats; times in the scheduler are integer seconds relative to the deadline (T = 0). Iterate in a defined order.
4. **Public API.** New exports go in the folder's `index.ts` (each folder is a subpath export, `@honestonions/engines/<folder>`). Give each a one-line TSDoc that says what it returns in domain words. Copy the shape of the nearest existing function in the same file.
5. **Issues, not exceptions.** Engines report problems a cook or author can act on as strings in `issues` (`Expansion.issues`, `Timeline.issues`, `lib.issues`). Throw only for programmer errors. Copy the wording style of the nearest existing issue string.
6. **Tests first.** The brief's provided tests (`specs/<n>/`) are the contract: `git mv` them into place and make them pass. Add any extra test to a **new** file in `packages/engines/test/`, using the loader pattern in `.agents/skills/honest-onions-tests/SKILL.md`.
7. **Golden files.** Fixtures (`fixtures/recipes/*.json`), reference data, and existing tests are the contract. Change one only when the brief's **Files** list names it and says why; the guard asks the operator first, and `pnpm verify` lists every changed golden file. If an existing assertion fails, your change broke a rule someone settled: stop and show the operator the assertion and the code, don't "update the expectation".
8. **Check with the CLI** when the brief says to: `pnpm hon expand <impl> --set servings="8 {serving}"`, `pnpm hon schedule <impl> --serve-by 18:00`, `pnpm hon review <impl>`, `pnpm hon show <impl>`. `pnpm hon check` runs inside `pnpm verify`.
9. **Docs.** Update only the sections the brief's **Docs** list names, with the text it gives (`docs/` is protected; the guard asks the operator).

## Where things are

| What | File |
|---|---|
| Expansion: pins, choices, scale factors, `step`, `applies`, batches, state guards, optional nodes | `packages/engines/src/core/expand.ts` (`expand()`) |
| Library build and its checks; subtypes; inherited facts and storage | `packages/engines/src/core/library.ts` |
| Graph structure checks, topological order | `packages/engines/src/core/graph.ts` |
| Shopping list, purchase units, pan-area scale | `packages/engines/src/scale/index.ts` |
| Scheduler, goals, hard-constraint validation | `packages/engines/src/schedule/index.ts`; text in `schedule/text.ts`, `schedule/fmt.ts` |
| Lint rules | `packages/engines/src/lint/index.ts` (skill `honest-onions-lint`) |
| Cards, expansions, reviews | `packages/engines/src/render/index.ts` |
| CLI (`pnpm hon`) | `packages/engines/src/cli.ts` |

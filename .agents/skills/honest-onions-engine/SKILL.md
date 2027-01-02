---
name: honest-onions-engine
description: "Checklist for adding or changing an engine rule in packages/engines (core, scale, schedule, lint, render) with its golden tests. Read when changing how recipes expand, scale, schedule, lint, or render."
---

# Change an engine rule

Read `.agents/skills/honest-onions-domain/SKILL.md` first. Then:

1. **Find the canonical function** in the domain guide. If two callers need the same rule, extract or extend one shared implementation.
2. **Respect the folders** (`scripts/boundaries.test.ts` enforces them):
   - `core` (library, graph, expand, allergens, equipment) imports no other engine folder;
   - `scale` imports `core`; `schedule` and `lint` import `core`; `render` imports `core` and `scale`;
   - only `src/cli.ts` does I/O. Engines take reference data (equipment types, kitchens) as arguments.
3. **Keep it pure and deterministic.** No `Date`, `Math.random`, `process`, `console`, `fetch`, or timers. Amounts are `Rational`, never floats; times in the scheduler are integer seconds relative to the deadline (T = 0). Iterate in a defined order.
4. **Public API.** New exports go in the folder's `index.ts` (each folder is a subpath export, `@honestonions/engines/<folder>`). Give each a one-line TSDoc that says what it returns in domain words. Copy the shape of the nearest existing function in the same file.
5. **Issues, not exceptions.** Engines report problems a cook or author can act on as strings in `issues` (`Expansion.issues`, `Timeline.issues`, `lib.issues`). Throw only for programmer errors. Copy the wording style of the nearest existing issue string.
6. **Tests.** Cover the intended behavior in `packages/engines/test/` using the loader in `.agents/skills/honest-onions-tests/SKILL.md`.
7. **Golden files.** Check each change to fixtures, reference data and existing assertions against the domain model. Explain changed expectations in review. Investigate failures before updating any expected value.
8. **Check relevant CLI output.** `pnpm hon expand <impl> --set servings="8 {serving}"`, `pnpm hon schedule <impl> --serve-by 18:00`, `pnpm hon review <impl>`, `pnpm hon show <impl>`. `pnpm hon check` runs inside `pnpm verify`.
9. **Docs.** Keep the corresponding domain rules and examples accurate.

## Where things are

| What | File |
|---|---|
| Expansion: pins, choices, scale factors, `step`, `applies`, batches, inline alternatives | `packages/engines/src/core/expand.ts` (`expand()`) |
| Library build and its checks; subtypes; inherited facts and storage | `packages/engines/src/core/library.ts` |
| Graph structure checks, topological order | `packages/engines/src/core/graph.ts` |
| Shopping list, purchase units, pan-area scale | `packages/engines/src/scale/index.ts` |
| Scheduling and timeline validation entry points | `packages/engines/src/schedule/index.ts` |
| Problem preparation, placement and replay | `packages/engines/src/schedule/problem.ts`, `packages/engines/src/schedule/placement.ts` |
| Goal measurement and hard constraints | `packages/engines/src/schedule/validation.ts` (`measure()`, `validate()`) |
| Goal comparison | `packages/engines/src/schedule/model.ts` (`compareGoals()`) |
| Timeline text | `packages/engines/src/schedule/text.ts`, `packages/engines/src/schedule/fmt.ts` |
| Lint rules | `packages/engines/src/lint/index.ts` (skill `honest-onions-lint`) |
| Cards, expansions, reviews | `packages/engines/src/render/index.ts` |
| CLI (`pnpm hon`) | `packages/engines/src/cli.ts` |

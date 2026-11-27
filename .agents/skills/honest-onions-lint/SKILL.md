---
name: honest-onions-lint
description: "Checklist for adding a recipe lint rule in packages/engines/src/lint (a deterministic check over one Implementation, recorded in fixtures' expect.lint). Read when a brief adds or changes a lint rule."
---

# Add a recipe lint rule

Read `.agents/skills/honest-onions-domain/SKILL.md` first. "Lint" here means the **recipe** lint in `packages/engines/src/lint/`, not ESLint.

1. **Shape.** A rule is a `Rule`: `{ id, severity, check(impl, lib) => Finding[] }`, where a finding is `{ at, message }`. Copy the nearest existing rule in `lint/index.ts` (`doubleUse`, `unconsumedPort`, `equivalentMismatch`).
   - `id` is kebab-case (`unconsumed-rest`).
   - `severity` is `"error"` when the recipe is wrong, `"warning"` when the author must decide.
   - `at` is `"<impl>/<node>"` or `"<impl>/<node>.<port>"`: the form fixtures use in `expect.lint`.
   - `message` says what's wrong and what to do, in the domain's words.
2. **Register it** in `RULES`, at the end. `lintImplementation()` runs them in that order.
3. **Reuse the library.** Draws and refs: `refOf()`, `nodeOfRef()`; Product facts: `conversionsOf()`; quantities: `parseQuantity()`, `convertQuantity()`, `displayQuantity()`. Never re-parse a quantity string by hand.
4. **Pure and deterministic:** findings in node order, no I/O.
5. **Fixtures.** `pnpm hon check` fails on any finding a fixture doesn't record in `expect.lint` (`{ "rule", "at", "suggest" }`). If the new rule fires on existing fixtures, the brief lists each finding and says whether the fixture records it (exact JSON given) or the rule is wrong. A finding the brief doesn't list is a stop: show it to the operator.
6. **Tests.** A new file in `packages/engines/test/`, building small Implementations inline with `Implementation.parse()` the way `lint.test.ts` does (its `impl()` and `op()` helpers), one test per finding and one for the case that must not fire.
7. **Docs:** add the rule to the list in `docs/fixture-authoring.md` › Workflow (the `pnpm hon check` bullet), with the text the brief gives.

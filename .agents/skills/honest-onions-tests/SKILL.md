---
name: honest-onions-tests
description: "How to write and run Vitest tests in Honest Onions: loading the fixture library, asserting through public exports, golden values, and keeping tests fast and bounded. Read before writing or moving any test."
---

# Writing tests

- **Runner:** Vitest. `pnpm verify` runs everything; for a fast loop, `pnpm exec vitest run packages/engines/test/<file>.test.ts -t "<name>"`.
- **Where:** `packages/<pkg>/test/*.test.ts` for package code; `scripts/*.test.ts` for the repo's own scripts and gates. Put new tests in a **new file** named after the feature (`rounding.test.ts`). Existing test files are golden: the guard asks the operator before you edit one.
- **Provided tests** from a brief live in `specs/<issue>/`, outside every glob. Their first line is `// Target: <path>`. `git mv` each to its target, then make it pass. Never weaken, skip, or delete one. If one looks wrong, stop with a SPEC QUESTION block (`.pi/prompts/issue.md`, step 4.7): the assertion, what it got, and the code it depends on.
- **Load the fixture library** exactly as the existing engine tests do:

  ```ts
  import { readFileSync, readdirSync } from "node:fs";
  import { join } from "node:path";
  import { describe, expect, it } from "vitest";
  import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
  import { buildLibrary, expand } from "../src/core/index.ts";

  const dir = join(import.meta.dirname, "../../../fixtures/recipes");
  const lib = buildLibrary(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
  );
  ```

  For equipment and kitchens, copy the `registry` and kitchen setup at the top of `packages/engines/test/schedule.test.ts` (reference data is read in tests, never in engine code).
- **Small cases inline:** build an Implementation with `Implementation.parse({ ... })`, like the `impl()` and `op()` helpers in `packages/engines/test/lint.test.ts`.
- **Assert through public exports** (`../src/<folder>/index.ts`, `../src/index.ts`), never private helpers.
- **Assert what the domain says**, in its units: `displayQuantity(q)` strings ("about ½ cup"), shopping-list `totals`, `Expansion.issues`, `Selection.made` / `surplus`, timeline task times in seconds relative to the deadline. Copy the assertion style of the nearest existing test for the same engine (`toEqual` on arrays of issue strings; `toMatchObject` for partial objects).
- **Name each test after the rule it checks**, in domain words: `it("rounds a cook's servings up to whole pies and reports the surplus")`.
- **No `.only`, `.skip`, `.todo`, or `.fails`** (`scripts/boundaries.test.ts` fails on them). No `!` is needed to silence anything in tests, but it's allowed there.
- **Bounded:** tests have a 20 s timeout. Nothing here needs I/O beyond reading fixtures; never spawn processes or touch the network in a test.
- **Hashes:** a test that pins a content id needs an independent recomputation (sorted-key compact JSON, then SHA-256). Don't update a pinned digest to whatever the code now prints.

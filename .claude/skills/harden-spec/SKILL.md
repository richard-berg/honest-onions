---
name: harden-spec
description: 'Turn a Ready Honest Onions task or bug (engines, schema, converters, API, database, web) into an Agent brief that a cheap model (DeepSeek via Pi) can build: a Light brief (goal, files, canonical functions, and acceptance tests run once on main) by default, or a Full brief, with every contract verified and the tests proven against a stub, for format, fixture, and licensing work. Use when the operator says "harden #N", "brief #N", or "prepare the next issues for Pi".'
argument-hint: <issue number> [more issue numbers]
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree on a unique topic branch from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

# Brief an issue for a cheap builder

**Trust the builder more (operator, 2026-11-28).** DeepSeek Flash built #136, #137, and #138 correctly with no questions, no tool errors, and honest self-reports, and the gates (`pnpm verify`: typecheck, ESLint, the architecture tests, `hon check`, golden-file listing) catch the rules that matter mechanically. What gates can't catch, a rule that's wrong in meaning, is caught by the sampled review and each milestone's red-team (`.claude/skills/review-build`), and before M0 nothing depends on the code. So a brief states the goal and the contract, not the code: Opus time goes to the tests and the decisions, and to getting to M0.

Still assume the builder:
- doesn't know the domain, and reads everyday meanings into domain words ("batch", "step", "choice", "the graph", "lint");
- will re-derive a rule inline rather than find the canonical function, unless the brief names it;
- will make a failing expectation match its output, if nothing stops it (the moved specs and golden files stop it).

**The economics (operator, 2026-11-28).** Don't build the issue yourself, and don't write its fix into the brief: #137's and #138's briefs held the exact fix text, so Opus wrote the code and DeepSeek pasted it, for about $2 of Opus per 10 lines. A test bug that reaches the builder costs one `/fix-spec` round (Sonnet). Hand fact gathering to the `spec-scout` agent (Sonnet) only for a Full brief.

**Scope (operator, 2026-11-27; widened 2026-12-19, roadmap D8):** cheap builders take any `type:task` or `type:bug` whose behavior the brief's tests can pin down: engines, schema, converters, the API, the database, and the web client. Fixture authoring, decisions, research, writing, cloud and credentials, and copying from another repository stay with strong models and the operator. For app work, every visible behavior the issue asks for needs a test through the scaffold's own test setup (the builder can't see a browser), and the brief names the existing file whose pattern to copy. If an issue needs new or changed fixtures, you author them here (`docs/fixture-authoring.md`, operator review), and the brief carries them as exact text (Full tier).

**Batch it.** Brief several Light issues in one session, show the operator all of them at once, and land them with one OK (step 7). A Light brief should take minutes, not an hour.

## 0. Pick the tier

| Tier | When | What it holds |
|---|---|---|
| **Light** (default) | Any `type:task` or `type:bug` in scope that isn't Full. | The Light template (step 6): goal, files, the canonical functions, the signatures the tests import, and acceptance tests run once on `main`. No steps, no fix text, no traps, no scout, no stub. |
| **Full** | `format-change`; anything touching `canonical.ts`, `schema.ts`, `contentId()`, or the quantity grammar (hashes can't be fixed later without a migration); any fixture or `packages/reference-data/` change; licensing or third-party content; or the operator asks. | Steps 2–6 in full: the scout, contracts, steps, traps, exact text for every protected edit, and tests proven against a stub. A reference build only when the operator asks. |

## 1. Gate
- An issue that edits `packages/recipe-schema/src/canonical.ts` or `schema.ts` is Executor = Pair, not Agent: Pi's guard refuses those files unattended, whatever the brief says (#15). Switch it and leave it to the driver or the operator.
- `pwsh scripts/agent-queue.ps1 -Blocked`, `gh issue view <n>` (the body), and `gh issue view <n> --comments` (comments only: nothing at all when there are none). Brief only issues that are Ready, Executor = Agent, and **have every blocker closed**. If blockers are open, say so and skip the issue.
- Skip `external` issues, and anything `type:decision` or mostly fixture authoring: say why.
- If it already has `agent-brief`, check whether `main` has moved under the brief; refresh the brief or leave it.

## Light tier, start to finish
1. Read the issue and the code it names: a few greps and the functions it changes. Name the canonical functions the builder must call (`.agents/skills/honest-onions-domain/SKILL.md` lists them).
2. Settle any decision the spec leaves open. One that changes a *Settled* doc or domain semantics goes to the operator.
3. Write the acceptance tests to `specs/<n>/<name>.test.ts`, as step 5 describes (first line `// Target: …`, real fixtures, public exports only, the existing tests' assertion style). Cover the issue's cases and the case that must not change. Skip the misfire matrix: the milestone red-team covers it.
4. Run them once on `main`: copy each to its target in a scratch `git worktree`, run `pnpm exec vitest run <target>`, and read each failure. A new-behavior test must fail at its own assertion, or at a missing export the brief's **Contracts** line names; a setup or fixture-loading failure is a test bug. Then run `pnpm typecheck` there: every error must be a missing export the **Contracts** line names (TS2305), since vitest strips types and never sees the rest. #72's spec read an optional field without a check (TS18048), passed under vitest, and stopped all three of Pi's attempts at `pnpm verify`. Then `pnpm lint` there: every error must be on a line that uses such a missing export. #175's spec helper tripped `no-unsafe-return`, and stopped all three attempts the same way. Record the counts for the brief. Throw the worktree away.
5. If the change needs a protected path, a golden change, or more than about 5 files, it's Full: start again at step 2.
6. Write the brief from the Light template (step 6), and land it with the batch (step 7).

**Steps 2–6 are the Full tier.** A Light brief uses only step 5's rules for writing tests and step 6's Light template.
## 2. Verify against the code at `origin/main`
**Gather the facts with the scout, then judge them yourself.** Spawn the `spec-scout` agent (`.claude/agents/spec-scout.md`, Sonnet) once per batch of issues, with:
- each issue number, and the parent epic's;
- every symbol, field, file, fixture id, and package the spec names or assumes, as a list;
- the minimal code change you'd make for each issue (a sentence or a short diff), so it can run the suite against it;
- the premises you want probed ("what `pnpm hon expand menu` reports for the tart", "which issues pie-dough already reports").

It returns a facts sheet: each name's real path and signature (or "not found"), the canonical functions involved, every fixture and existing test that holds a value the change touches, and the verbatim `pnpm verify --all` failures under the minimal change. It reads the code so you don't have to: read only what the sheet flags as surprising, missing, or ambiguous, and the canonical functions the builder must call. Skip the scout for a Light brief; the facts fit in a few greps.

Then check what the scout can't judge:
- Name exactly which canonical functions the builder must call (`.agents/skills/honest-onions-domain/SKILL.md` lists them), and which private helpers it must change rather than copy.
- Check the spec against AGENTS.md's hard rules, the ADRs it cites, and the *Settled* sections of `docs/domain-model.md`. On a real conflict, **stop and ask the operator**; don't paper over it.
- **Name what the change will break.** Each fixture value and existing test in the scout's sheet that the new rule changes goes in the brief with its exact fix, or the builder will either stall or "fix" your new code. Every existing test that changes is a golden change: the brief names it, says why, and gives the new assertion verbatim. An existing assertion that has to change is also a decision the operator sees (step 7).
- **Find the doc lines the change makes wrong.** For each doc the brief edits, and each decision you record, read the whole section (and grep the doc for the terms the decision changes), and put every line it contradicts in the brief's **Docs** with exact text. #23 recorded "no `units` folder for now" in ADR-004 but left that section's `units` package bullet and its `core ← units ← scale` edge saying the opposite. The builder rightly flagged them instead of guessing, which left them stale on `main`.
- **Don't hand the builder a test whose premise you haven't seen.** Every premise a test relies on (what a fixture expands to, which issues it already reports, a timeline's task order) is in the scout's sheet from a run, or you probe it yourself with a throwaway test or `pnpm hon …`, then delete the probe.
- **Protected paths** the work must touch (`docs/`, `schema.ts`, `canonical.ts`, `package.json`, fixtures): give the builder the exact text, in fenced blocks. The guard auto-approves an edit whose old and new text both appear verbatim in the brief's fenced blocks, so exact text also saves the operator a prompt (`.pi/extensions/guard/brief.ts`).
- A new dependency is the operator's call before you brief it; ask now. (The driver adds one itself, in the specs PR, under D7: `.claude/skills/drive`, step 4.)
- Anything that's the operator's to do (editing other issues, a private generator such as `gen_complex.py`, accounts) goes in an "Operator, after landing" line, never in the builder's steps.
- **A harness line the change makes stale or needs** (a skill under `.agents/skills/`, an `AGENTS.md` command row) goes in the brief's **Docs** with exact text, like any other doc. #17 put "add a `pnpm schema` line to the schema skill" under "Operator, after landing"; the operator handed it back to the builder, which wrote its own wording in a second commit after another round trip.

## 3. Decide everything
Turn every conditional, option, threshold, and judgment in the spec into a decision. Record any decision that goes beyond the spec under "Decisions made while hardening", and post those as an issue comment too. A decision that changes a *Settled* doc or domain semantics isn't yours: ask the operator.

## 4. Size
A Full brief must fit about 8 steps and about 12 files; a Light one, about 5 files. If it doesn't, propose a split to the operator (new issues, blocked-by links) instead of writing a brief.

## 5. Write the acceptance tests
- Write real Vitest files to `specs/<n>/<name>.test.ts`. Each file's first line is `// Target: <repo path where the builder must git mv it>`. Write them **as they'll exist at the target**: imports relative to the target, the real fixture library (the loader in `.agents/skills/honest-onions-tests/SKILL.md`), and real fixture ids.
- Targets are **new** files (`packages/engines/test/<feature>.test.ts`). Existing test files are golden; changing one is a golden change with exact text in the brief.
- Cover every acceptance criterion, the case that must not change, and each issue string. Name each test after its criterion, in domain words.
- Assert behavior through public exports only, so the builder has room to implement.
- **Assert the way existing tests do:** `toEqual` on arrays of issue strings, `toMatchObject` for partial objects, `displayQuantity()` strings for amounts a cook sees, seconds relative to the deadline for timelines.
- New fixtures go in `specs/<n>/<name>.json` (a target for each in the brief's **Files**); edits to existing fixtures go in the brief as exact old → new JSON. `specs/` is outside every test glob and `hon check`, so committing it keeps CI green.
- **Write a test for each way the control could misfire.** When the issue adds a check (a recipe lint rule, a Zod refinement, a JSON Schema pattern, a guard rule), tests drawn from the spec's own examples cover only what its author thought of. Decide the verdict for each form below, and write it as a test or as a "Known limits" line the operator approves. `review-build` later **runs** these attacks against the real code; your job is to settle what the right answer is.
  - every node kind and edge form that can reach it: `input`, `use`, `op`, `discard`, `choice` options, Implementation outputs; whole, measured, `remainder`, and as-needed draws;
  - every quantity form: ranges, bounds, `~`, compound `+`, `$param` amounts, rates, named units, and amounts that convert only through a Product's facts;
  - malformed input to every parser it calls (unreduced fractions, `01`, `4/1`): the check must return a verdict, never throw;
  - the consumer: what `pnpm hon check`, the renderer, or the shopping list actually does with the finding or the value.

  #134's 15 tests all passed, yet a `discard` taking the rest triggers `split-overdraw` (#138); #17's tests passed, yet `Bundle.safeParse` throws on `"2/4 per {serving}"` (#137). Both were forms on this list that no test covered.
- **Prove the tests against a stub, not a build.** In a `git worktree` in your scratch directory (the shared checkout stays untouched), or by handing it to the scout:
  1. Write the brief's **Contracts** as a stub at their target paths: real types and signatures, each function body `throw new Error("stub")` (or the smallest change that makes an existing function reach the new branch).
  2. `git mv` the specs to their targets. `pnpm typecheck` and `pnpm lint` must pass: the tests compile against the contracts exactly as written.
  3. `pnpm exec vitest run <each target>`. **Every new-behavior test must fail, and fail at the stub or at its own assertion**: read each failure message. A failure in fixture loading, a missing export, or a setup error is a test bug. A new-behavior test that *passes* against the stub is vacuous: fix it. Tests of "the case that must not change" must pass.
  4. Record the result for the brief ("against the stub: 12 fail at the stub, 3 must-not-change tests pass").
  Then throw the worktree away and commit only `specs/<n>/`.
- **A reference build, only when the operator asks.** On the same scratch worktree, build the brief from its own contracts and steps, quickly, until `pnpm verify --all` passes. Every change you needed beyond the brief is a bug in the brief or the tests: fix it there.
- **Every number and state the brief quotes comes from a run, not a grep:** how many declarations, tests, or findings; which tests fail at step 1. #23's first draft counted 70 exports by grep where the test's own parser (rightly) found 69, and said 14 tests where Vitest ran 15. A builder told "expect 70" stops, or worse, adds one.
- **A step's check must be able to pass at that step.** Once step 1 moves the specs into place, `pnpm verify` fails on their typecheck and lint until every export they import exists. So a check before then names something narrower: "`pnpm exec vitest run packages/engines/test/schedule.test.ts` passes, and typecheck fails only in the moved spec". #39's step 3 said "`pnpm verify` passes" with the spec already moved; the builder had to judge what to check instead.
- **A property that skips cases must show it ran.** When a property `continue`s past inputs its oracle can't judge (#133's waste law skips a line whose amounts don't all convert), count the cases it checked and assert the count is above zero, or a fixture change can make it pass vacuously.
- **A claim that one check is looser than another is tested by generating inputs, not by listing them.** For #17's "the patterns are looser than `isCanonicalQuantity()`", generate canonical quantities (as `quantity-laws.test.ts` does) and assert that each one matches. A hand list covers only the cases its author thought of.
- **Check that the convention you prescribe is what the tooling reads.** #23's first draft accepted `/** text @experimental */`, but TypeScript reads a JSDoc tag only at the start of a comment line; the test now requires the tag on its own line. A stub run catches a spec that doesn't compile, but not one that compiles and asserts the wrong convention: in Tactus's first build (#58), all four spec bugs compiled fine and failed only at run time. Probe the tooling itself (a two-line file through `tsc` or the parser) when a test depends on how it reads something.

## 6. Write the brief
Append it to the issue body. Keep the original spec above it, unchanged, followed by a line `---`.

**Light tier**: exactly this structure:

````markdown
## Agent brief (light)
Briefed against `<short sha of origin/main>` on <YYYY-MM-DD>. This brief wins over anything above it.

**Goal:** <one or two sentences: what's true after the change, in domain words>.

**Read:** `.agents/skills/honest-onions-domain/SKILL.md`, `.agents/skills/honest-onions-tests/SKILL.md`, <other skills it needs>, and `<each file to change>` (<the symbols or line ranges, for a file over about 300 lines>).

**Files**
- modify: `<path>`; …
- move: `specs/<n>/<file>` → `<target>`
- New private helpers and small edits inside these files are fine.

**Contracts:** <only the new exports the tests import, as signatures in a `ts` fence; omit the line when there are none. `agent:merge` holds a PR when a fenced line isn't in the code word for word, so end a class line at its `{` (`export class XError extends Error {`, never `{}`) and describe a Zod shape in prose (#174, #166, #446)>

**Call, don't re-derive:** `<canonical function>` for <rule>; …

**Acceptance tests:** `specs/<n>/<file>` (N tests). On `<sha>`, M fail at their own assertions (or at the missing exports above) and K pass now and must keep passing. All must pass unmodified.

**Stop and ask if:** the change needs a file not listed, or an existing test, a fixture, or `pnpm hon check` changes; plus the AGENTS.md list.

**Commit:** `<area>: <title> (#<n>)`.
````

**Full tier**: exactly this structure:

````markdown
## Agent brief
Hardened against `<short sha of origin/main>` on <YYYY-MM-DD> (Full tier). This brief wins over anything above it.

**Read** (in full, before planning):
- `.agents/skills/honest-onions-domain/SKILL.md`
- `.agents/skills/<other skills this needs>/SKILL.md`
- `<canonical example file to copy the shape of>`: <why>
- `docs/domain-model.md` § <heading>: <only if truly needed; say which paragraph>

**Files**
- create: `<path>`: <what goes in it>
- modify: `<path>`: <what changes>. Read: <in full | the symbols or line ranges to read>.
- move: `specs/<n>/<file>` → `<target>`
- golden: `<fixture or existing test>`: <exactly what changes, and why>
- do not touch: <anything nearby that's tempting but out of scope>

**Contracts** (exact; copy them):
```ts
<every new exported type, Zod schema, and function signature>
```

**Reuse; don't re-derive:** `<fn>` from `<file>` for <rule>; …

**Steps**
1. <one small, checkable action, naming its files>. Check: `pnpm verify` passes, or "tests in X now compile".
2. …

**Acceptance tests:** `specs/<n>/…` (N tests; against a stub, M fail at the stub and K must-not-change tests pass). All must pass unmodified.

**Traps**: specific ways a literal reader would get this wrong:
- <e.g. "step" here is a scale param's whole-batch size, not a recipe step>
- …

**Known limits** (operator-approved): <forms the check deliberately doesn't catch; omit if none>

**Docs:** <exact sections and exact text>.

**Stop and ask if:** <conditions specific to this issue>, plus the AGENTS.md list.

**Commit:** `<area>: <title> (#<n>)`. Labels to confirm: <format-change, if any>.

**Operator, after landing:** <edits to other issues, private generators; omit if none>
````

Give **exact text** for every doc edit, fixture edit, protected-path edit, and changed assertion. Exact text costs you a few lines; paraphrased instructions are where cheap builders drift. It also lets the guard approve the edit without asking.
- **Put exact text in a fenced block, never in inline code.** Use ` ```text ` (or a four-backtick fence when the text itself holds a fence), with old and new as separate blocks. Inline code can't quote text that starts or ends with a backtick: #23's ADR text began with `` `render` ``, the span ate that backtick, and the builder had to ask, which cost an operator round trip. The guard only matches text inside fences, too.
- **Check each old text matches the file once:** `grep -cF '<old text>' <file>` prints `1`. The builder's edit tool needs an exact, unique match.
- **Say what to read in each long file.** The builder reads every file it modifies in full unless the brief says otherwise. For a file over about 300 lines where the change is local (#23: comment lines above exports in two 1,000-line files), name the symbols or line ranges on its **Files** line. Otherwise the builder either spends context on the whole file or skips part of it on its own judgment, as #23's builder did.

## 7. Land the brief
- Show the operator every brief in the batch at once, with its test list and any golden change, and get one yes before writing to GitHub. **Under the driver (roadmap D7, `.claude/skills/drive`) there's no yes:** land the specs through a PR from branch `specs/<n>-<m>-<id>` and merge it when CI is green.
- Commit the batch's `specs/<n>/` folders in one commit with explicit paths, as "Acceptance tests for #<n>, #<m> (agent brief)", with the Co-Authored-By trailer, and push after the operator's OK (or, under the driver, as that PR).
- Append the brief: `gh issue view <n> --json body --jq .body > <scratch>/body.md`, append the brief file, then `gh issue edit <n> --body-file <scratch>/body.md --add-label agent-brief`.
- Tell the operator what you decided and each brief's tier, in a few lines. Then the builds: `pnpm pi:runs <n> <m> …` in the devcontainer, which builds each issue unattended and opens a PR for each winner; the operator merges the green ones with `pnpm agent:merge` on the host (`.devcontainer/README.md`). `/issue <n>` in Pi is for pairing on one.
- **When a builder asks a spec question** (its "SPEC QUESTION" block), the operator runs `/fix-spec <n>` here with the block pasted. That skill (Sonnet) fixes `specs/<n>/` or the brief, or says the builder is wrong, and writes the message to paste back. Fold what it found into this skill if it's a pattern.
- If you amend a brief after a builder has started, the builder won't re-read the issue. Record the update on GitHub and request a fresh build of the new revision.

## Writing style for briefs
- Imperative, concrete, one fact per bullet. Name files and symbols in backticks. No "consider", "ideally", "if appropriate", or "as needed".
- Prefer "call `conversionsOf(lib, product)`" over "look up the Product's facts".
- Never assume the builder remembers anything from another issue. Repeat what it needs.
- Say **recipe graph** or **history graph**, never "the graph"; say "recipe lint" when you don't mean ESLint.

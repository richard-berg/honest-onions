---
name: review-build
description: "Review cheap-model (DeepSeek via Pi) builds of briefed Honest Onions issues, and the M0 driver's own builds and briefs, as a sample: a batch of about 10 (pnpm agent:merge says when; scripts/drive.sh starts it on Opus in the container), any build that failed twice or was held, or a milestone red-team. Pulls the Pi session logs out of the devcontainer, checks each commit with scripts/review-check.ts, has a Haiku agent list stumbles only where a log shows trouble, red-teams the controls the builds add, triages findings against M0, and changes the harness only for failures or repeated stumbles. Use when the operator says \"review the builds since <sha>\", \"review the build of #N\", names a Pi session id, or asks how offloaded builds went."
argument-hint: <since sha | issue numbers | Pi session id>
---

# Review cheap-model builds

## When to review (operator, 2026-11-28)
Builds land as PRs that the operator merges in batches with `pnpm agent:merge`, which runs `scripts/review-check.ts` on every PR first and holds any that don't match their brief. So a strong-model review is a sample, not a gate:
- **A batch of about 10 builds** (`pnpm agent:merge` says when one is due): "review the builds since <sha>". Pi's builds and, since D8, the driver's commits (its Pair builds and the briefs it lands) count. List them with `git log --reverse --format='%h %ae %(trailers:key=Co-authored-by,valueonly,separator=%x2C) %s' <sha>..origin/main`: a build has an `@honestonions.org` address, which names the harness and model (`pi-deepseek-flash@`, `claude-opus@`; `agent@` and `driver@` before 2026-12-23), as its author or, since PRs land squashed (2026-12-23), as a co-author.
- **Any build that failed**: it stopped and needed the operator, it asked a SPEC QUESTION, its CI went red, or `agent:merge` held it.
- **Each milestone's red-team**: before a Phase R epic or a milestone closes, attack every control it added (step 2's list), across all its builds at once.

**In a batch**, spend the time where it pays: run `review-check.ts` and read the condensed log's header (cost, tool errors, guard refusals) for every build, but send a log to the `build-log-reader` only when its header shows errors, refusals, or operator turns, or its commit has "Spec adaptations:". Red-team only the builds that add a control (a lint rule, a refinement, a parser, a guard rule), briefly. End the review with a commit whose message has the trailer `Reviewed-through: <sha of the newest build reviewed>` (when there's nothing to fix, add a line to `docs/review-log.md`: the date, the batch, and "nothing to fix"): `agent:merge` counts the builds since it.

## Run by the driver (D8)
`scripts/drive.sh` starts this skill in the devcontainer, on Opus, with permissions bypassed, when a batch is due or an issue is labeled `needs-review` (a build that failed twice). Nobody is watching. Everything else in this skill applies, with these changes:
- **The logs are local.** Pi's sessions are in `~/.pi/agent/sessions/` (unattended runs: `~/.pi/agent/sessions/runs/<issue>/<attempt>/`), and each run's summary and attempts' final messages are in `~/.pi/agent/runs/<issue>-<time>/`. There's no Docker: skip step 1's `docker run`, and work in a scratch directory under `/tmp`.
- **The driver's builds** (author or co-author a `claude-*` or `pi-*` `@honestonions.org` identity, PR branch `drive/<n>`) have no brief and no Pi build log; in the `agent=claude` mode (roadmap D10) a `builder` subagent wrote them and a `build-reviewer` has already attacked them. Read the diff yourself: AGENTS.md's hard rules, tests for every behavior the issue asks for, decisions recorded in the PR body (and *Proposed* in a doc where one belongs), and nothing knowingly cut without a line in #141. Red-team any control they add, as for Pi's.
- **Pi mode queue:** after a `--driver pi` run, the due batch and failed builds are recorded in `~/.honest-onions/drive/review-queue.json`, with `needs-review` labels kept. When Claude is back, the normal review scope covers them; check the queue file for any extra oversight item Pi recorded rather than ran.
- **Fresh-eyes Pi reviews** (`pnpm pi:runs --fresh-eyes`, `.pi/prompts/fresh-eyes.md`) are a cheap pre-PR second look, not a strong-model review: a passing `REVIEW: pass` never replaces this review.
- **The driver's briefs** (its `specs/…` commits): spot-check two per batch. Do the tests cover the issue's criteria and the case that must not change, and would each new-behavior test fail without the feature? A weak brief lets a wrong build pass, so a finding here is an M0 finding. When you change a provided test file (its shared helpers most of all), run the **whole** file against the stub, not just the tests you added: a review gave #32's shared `stew` a storage limit, which broke an older test's expectation and cost a build round.
- **A failed build** (`needs-review`; one attempt and one retry): read the issue's comments for both, and its `drive/<n>` branch if the comments name one, then pick one: fix the brief or tests (in your PR) and comment `Review: rebuild` (the driver re-runs it); switch its Executor to Pair with a comment saying why; or, for a decision or something outside the repo, label it `needs-operator` (the drive skill's step 6). Then remove `needs-review`.
- **Don't ask anyone.** Where this skill says to ask the operator, apply the drive skill's step 6: only real decisions go to the operator, as `needs-operator` issues. The harness freeze still holds.
- **Land through a PR.** Commit on branch `review/<short sha>` with explicit paths (when there's nothing to fix, a line in `docs/review-log.md`; never an empty commit, which might not survive the merge: #216). Add the `Reviewed-through:` trailer only when the review covered a batch: a review of failed builds alone doesn't reset the cadence. Push, `gh pr create`, `gh pr checks <pr> --watch`, then `gh pr merge <pr> --squash --subject "<the PR's title>" --delete-branch`. Never pass `--body`: GitHub's own keeps the trailer. Then check that `git fetch origin && git log -1 --format=%h --grep='^Reviewed-through:' origin/main` prints your merge, when the review covered a batch.

## What a review is for
**Every stop, workaround, operator question, and "Spec adaptation" is a gap upstream**: in the brief (`.claude/skills/harden-spec`), the prompt (`.pi/prompts/issue.md`), `AGENTS.md`, the skills, or a gate. The builder is rarely the weak link. But **the harness is frozen** (operator, 2026-11-28): change it only for a build that failed (above) or a stumble seen in 3 or more builds, and list one-offs in the report instead. Fixing every stumble is how orchestration ate the time M0 needs.

**Where the Opus time goes (operator, 2026-11-28).** Scripts and cheaper models do the reading: `scripts/review-check.ts` checks the commit against the brief, and the `build-log-reader` agent (Haiku) lists the transcript's stumbles. You read their output, the source diff, and the excerpts they point to, never the whole transcript. Spend the rest on red-teaming: since briefs are no longer proven against a reference build, **the sampled reviews and the milestone red-teams are the only places anyone attacks the code**.

## 1. Get the evidence
- **The commit.** The builder pushes from the container's own clone, so the host checkout may not have it yet: `git fetch origin`, then `git show --stat <sha>`. Pull it in only if the working tree is clean apart from untracked files. An unattended run (`pnpm pi:runs`) doesn't push: its winner is a branch in the container's clone, named in the run's `summary.txt` (`.devcontainer/README.md`, "Unattended runs").
- **The session log** lives on the `honest-onions-pi-home` Docker volume, not on the host's `~/.pi` (the host's sessions are ad-hoc ones). Copy it into your scratch directory (Git Bash; `MSYS_NO_PATHCONV=1` stops it rewriting the container paths):
  ```bash
  MSYS_NO_PATHCONV=1 docker run --rm -v honest-onions-pi-home:/v -v "<scratch dir, as C:/…>:/out" alpine \
    sh -c 'cp $(find /v/agent/sessions -name "*<session id>*.jsonl") /out/session.jsonl'
  ```
  This works whether or not the container is running. Don't `find /` on the host for it: that takes minutes and finds nothing. Unattended runs keep theirs under `/v/agent/sessions/runs/<issue>/<attempt>/`.
- **Condense it:** `node .claude/skills/review-build/condense.mjs <scratch>/session.jsonl > <scratch>/condensed.txt`. The header gives the model, the cost, the cache-hit rate and its misses, each operator turn with the time since the builder's last message, every tool error, and every guard refusal. Read the header yourself.
- **List the stumbles with Haiku:** spawn the `build-log-reader` agent (`.claude/agents/build-log-reader.md`) with the path to `condensed.txt`. It returns one line per stumble, with its timestamp. For each line, read that part of the transcript yourself (`grep -n "^\[<seconds>s\]" condensed.txt`, then that range): the agent finds them, you judge them. Read further only where an excerpt doesn't explain itself.
- **The brief** as the builder saw it: `gh issue view <n> --json body --jq .body`, from `## Agent brief` on. Also `gh issue view <n> --comments`, and any `**Amended …:**` lines a `/fix-spec` round added.

## 2. Check the build
- **Mechanical checks: run `node scripts/review-check.ts <n> <sha>`.** It checks that each `specs/<n>/` file moved unchanged (R100), that only the brief's files changed and none from its "do not touch" line, that every golden file is named, that each fenced Contracts and Docs block is in the commit (and each old text is gone), the commit message's title, `Closes`, and trailer, CI for **this** commit, and that the issue is closed and Done. Read every FLAG and decide whether it's real: a Docs line Prettier rewrapped is a FLAG but not a finding (Contracts lines are compared without whitespace, trailing commas, `async`, or `//` and TSDoc notes, since #218). Each "Spec adaptations:" FLAG is a brief gap: find it in the transcript.
- **Phases.** From the agent's `Phases:` line: did it stop before planning only when something was unclear, and push only `pi/<n>` with a PR, without waiting? (An unattended attempt never pushes; `pi:runs` pushes the winner.) Did it run `pnpm verify` after each step, unpiped?
- **Read the source diff yourself** (`git show <sha> -- packages/`); don't trust the self-review or the script.
  - The commit message's claims (test counts, "nothing else differed") match the diff.
  - Comments the builder wrote match the code they describe. #134's builder put the description of the *waiting* draws on `Split.restTakers`, which holds every rest taker, and its self-review didn't catch it.
- **Red-team every control the issue adds (where the time goes).** For each recipe lint rule, Zod refinement, JSON Schema pattern, or guard rule, try inputs that get past it or make it misfire, and **run** them: a throwaway script in your scratch directory that imports the sources by absolute path and runs under `pnpm exec tsx`. Try:
  - every node kind and edge form that can reach it: `input`, `use`, `op`, `discard`, `choice` options, Implementation outputs; whole, measured, `remainder`, and as-needed draws;
  - every quantity form: ranges, bounds, `~`, compound `+`, `$param` amounts, rates, named units, and amounts that convert only through a Product's facts;
  - malformed input to every parser it calls (unreduced fractions, `01`, `4/1`): the check must return a verdict, never throw;
  - the consumer: what `pnpm hon check`, the renderer, or the shopping list actually does with the finding or the value.

  The brief's tests and "Known limits" say which verdicts the hardener settled; attack the rest. Reviewing #134 and #17 this way found a `discard` counted as "waiting" (#138) and a refinement that throws out of `safeParse` (#137). Prove each fix you propose before you file it: apply it, run the package's tests, then `git checkout` the file. A finding small enough for a Light brief (a repro test plus a one-line fix) goes to the cheap builder too: file it, and harden it at the Light tier.
- **Wall time:** a long gap between a CALL and its RESULT on an edit is usually the guard waiting for the operator, not the builder. #17 and #39 together waited 49 minutes on protected-path prompts. Report those gaps separately from the builder's own time. A prompt for an edit whose text *was* in the brief means the guard's brief match missed (`.pi/extensions/guard/brief.ts`): find out why.
- **Where it departed from the instructions,** even sensibly. A sensible departure means the instruction was wrong for this case: fix the instruction.
- **Cost:** the header's numbers, or `pnpm pi:usage` inside the container, plus this session's and the hardening session's from `pnpm claude:usage` on the host. Report the issue's total: strong model plus builder. Expect a cache miss after each long operator pause, since the provider's cache expires. Misses without a pause, or a hit rate well under 90%, mean something broke the prompt prefix: look for dates or other changing text in `AGENTS.md` or the prompt.

## 3. Trace each stumble to its layer
| What you see | Usually a gap in |
|---|---|
| A question in the plan, or a "Spec adaptation" | the brief: an ambiguity or a wrong fact. Add a rule to `harden-spec` so the next brief can't repeat it |
| A failed command, or a workaround for one | `.pi/prompts/issue.md` or `AGENTS.md` "Environment" |
| A guard refusal of legitimate work, or a protected edit the guard missed | `.pi/extensions/guard/rules.ts` and its tests |
| Something left stale and flagged rather than fixed | the brief's **Docs** or **Files**. Fix the stale lines on `main` too |
| A rule it got wrong that code could check | a gate (`scripts/*.test.ts`, lint), not more prose |
| Noise it had to reason past (warnings, unrelated output) | `AGENTS.md` "Environment": say what it is and that it's safe to ignore |

Confirm each root cause before you write the fix (re-run the failing command, read the config): a guessed cause becomes a wrong rule.

## 4. Triage, fix, and report
- **Triage every finding against M0** (the dogfood milestone; `docs/roadmap.md` D1 lists its scope). File an issue only for a finding that would affect M0: what a cook sees or does while dogfooding, lost or corrupted data, or anything in the format, canonical form, or hashes, which can't be fixed later without a migration. Add every other finding as one line to the post-M0 hardening issue (`gh issue list --search "Post-M0 hardening in:title"`). #137 (a throw on malformed input nobody writes) and #138 (a spurious warning) wouldn't have been filed under this rule.
- Keep fixes small, and in the file that owns them. Write each lesson where the next session reads it, with the issue number as its evidence, the way `harden-spec` records #23's. `AGENTS.md`, `.pi/`, `.claude/`, `.agents/`, and `docs/` are protected: the operator's request to review the build covers the fixes it finds, but list each one.
- **Follow-up issues** (M0 findings only): one per finding. Search for duplicates first (`gh issue list --state all --search …`). Give the repro, what isn't affected, and the verified fix or the options the operator must choose between; use the original issue's labels, and add it to the Project (`gh project item-add 2 --owner richard-berg --url <url>`).
- Run `pnpm verify --all`, then commit with explicit paths, as "Review of #<n>…#<m>'s builds: …", with the `Reviewed-through:` and Co-Authored-By trailers. Ask before pushing (in a driver run, land it as "Run by the driver" says).
- Report to the operator: what went well (with cost and time), each stumble with its root cause and fix, and anything left for them to decide.

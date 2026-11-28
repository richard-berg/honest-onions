---
name: review-build
description: "Review a cheap-model (DeepSeek via Pi) build of a briefed Honest Onions issue: pull its Pi session log out of the devcontainer, have a Haiku agent list its stumbles, check the commit against the brief with scripts/review-check.ts, red-team what it adds, and fold every stumble back into the brief process, the /issue prompt, or the harness. Use when the operator says \"review the build of #N\", names a Pi session id, or asks how an offloaded build went."
argument-hint: <Pi session id> [commit sha]
---

# Review a cheap-model build

ADR-017's review cadence: after every build, a strong-model session reads the Pi session log and the commit. **Every stop, workaround, operator question, and "Spec adaptation" is a gap upstream**: in the brief (`.claude/skills/harden-spec`), the prompt (`.pi/prompts/issue.md`), `AGENTS.md`, the skills, or a gate. Fix it there, not in the builder's code. The builder is rarely the weak link.

**Where the Opus time goes (operator, 2026-11-28).** Scripts and cheaper models do the reading: `scripts/review-check.ts` checks the commit against the brief, and the `build-log-reader` agent (Haiku) lists the transcript's stumbles. You read their output, the source diff, and the excerpts they point to, never the whole transcript. Spend the rest on red-teaming: since briefs are no longer proven against a reference build, **this is the only place anyone attacks the code**.

## 1. Get the evidence
- **The commit.** The builder pushes from the container's own clone, so the host checkout may not have it yet: `git fetch origin`, then `git show --stat <sha>`. Pull it in only if the working tree is clean apart from untracked files. An unattended run (`scripts/pi-runs.sh`) doesn't push: its winner is a branch in the container's clone, named in the run's `summary.txt` (`.devcontainer/README.md`, "Unattended runs").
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
- **Mechanical checks: run `node scripts/review-check.ts <n> <sha>`.** It checks that each `specs/<n>/` file moved unchanged (R100), that only the brief's files changed and none from its "do not touch" line, that every golden file is named, that each fenced Contracts and Docs block is in the commit (and each old text is gone), the commit message's title, `Closes`, and trailer, CI for **this** commit, and that the issue is closed and Done. Read every FLAG and decide whether it's real: a Contracts line Prettier rewrapped is a FLAG but not a finding. Each "Spec adaptations:" FLAG is a brief gap: find it in the transcript.
- **Phases.** From the agent's `Phases:` line: did it stop before planning only when something was unclear, and stop for an explicit "push"? (An unattended run never pushes.) Did it run `pnpm verify` after each step, unpiped?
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

## 4. Fix and report
- Keep fixes small, and in the file that owns them. Write each lesson where the next session reads it, with the issue number as its evidence, the way `harden-spec` records #23's. `AGENTS.md`, `.pi/`, `.claude/`, `.agents/`, and `docs/` are protected: the operator's request to review the build covers the fixes it finds, but list each one.
- **Follow-up issues:** one per finding. Search for duplicates first (`gh issue list --state all --search …`). Give the repro, what isn't affected, and the verified fix or the options the operator must choose between; use the original issue's labels, and add it to the Project (`gh project item-add 2 --owner richard-berg --url <url>`).
- Run `pnpm verify --all`, then commit with explicit paths, as "Harness fixes from reviewing #<n>'s build: …", with the Co-Authored-By trailer. Ask before pushing.
- Report to the operator: what went well (with cost and time), each stumble with its root cause and fix, and anything left for them to decide.

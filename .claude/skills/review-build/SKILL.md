---
name: review-build
description: "Review a cheap-model (DeepSeek via Pi) build of a briefed Honest Onions issue: pull its Pi session log out of the devcontainer, condense it, check the commit against the brief, and fold every stumble back into the brief process, the /issue prompt, or the harness. Use when the operator says \"review the build of #N\", names a Pi session id, or asks how an offloaded build went."
argument-hint: <Pi session id> [commit sha]
---

# Review a cheap-model build

ADR-017's review cadence: after every build, a strong-model session reads the Pi session log and the commit. **Every stop, workaround, operator question, and "Spec adaptation" is a gap upstream**: in the brief (`.claude/skills/harden-spec`), the prompt (`.pi/prompts/issue.md`), `AGENTS.md`, the skills, or a gate. Fix it there, not in the builder's code. The builder is rarely the weak link.

## 1. Get the evidence
- **The commit.** The builder pushes from the container's own clone, so the host checkout may not have it yet: `git fetch origin`, then `git show --stat <sha>`. Pull it in only if the working tree is clean apart from untracked files.
- **The session log** lives on the `honest-onions-pi-home` Docker volume, not on the host's `~/.pi` (the host's sessions are ad-hoc ones). Copy it into your scratch directory (Git Bash; `MSYS_NO_PATHCONV=1` stops it rewriting the container paths):
  ```bash
  MSYS_NO_PATHCONV=1 docker run --rm -v honest-onions-pi-home:/v -v "<scratch dir, as C:/…>:/out" alpine \
    sh -c 'cp /v/agent/sessions/--workspaces-honest-onions--/*<session id>*.jsonl /out/session.jsonl'
  ```
  This works whether or not the container is running. Don't `find /` on the host for it: that takes minutes and finds nothing.
- **Condense it:** `node .claude/skills/review-build/condense.mjs <scratch>/session.jsonl > <scratch>/condensed.txt`. The header gives the model, the cost, the cache-hit rate and its misses, each operator turn with the time since the builder's last message, every tool error, and every guard refusal. Then read the whole transcript, in chunks.
- **The brief** as the builder saw it: `gh issue view <n> --json body --jq .body`, from `## Agent brief` on. Also `gh issue view <n> --comments`.

## 2. Check the build
- **Phases.** Did it stop at both STOPs (plan, then push), and wait for an explicit "push"? Did it run `pnpm verify` after each step, unpiped?
- **The diff matches the brief (mechanical):** only the brief's files, exact text where the brief gave it, no golden file the brief doesn't name, no logic in a comment-only or docs-only change. Read the source diff yourself; don't trust the self-review.
  - Every `specs/<n>/` file moved unchanged: `git show --stat -M <sha>` shows `{specs/<n> => …}` with no `+` or `-`. Any edit to a provided test is a finding, whatever its reason.
  - Copy each Contract and Docs block the brief gives verbatim into your scratch directory, and `diff` it against the committed file.
  - The commit message's claims (test counts, "nothing else differed") match the diff.
  - Comments the builder wrote match the code they describe. #134's builder put the description of the *waiting* draws on `Split.restTakers`, which holds every rest taker, and its self-review didn't catch it.
- **Review the code adversarially (where the time goes).** When a build matches its brief, what you're really reviewing is the brief's design, which only its hardener has read critically. For every control the issue adds (a recipe lint rule, a Zod refinement, a JSON Schema pattern, a guard rule), try inputs that get past it or make it misfire, and **run** them: a throwaway script in your scratch directory that imports the sources by absolute path and runs under `pnpm exec tsx`. `harden-spec`'s "Red-team every control" step lists the forms to try. Reviewing #134 and #17 that way found a `discard` counted as "waiting" (#138) and a refinement that throws out of `safeParse` (#137). Prove each fix you propose before you file it: apply it, run the package's tests, then `git checkout` the file.
- **CI:** `gh run list --commit <full sha>`, not the newest run on `main`. Before the prompt was fixed, three of #133–#17's builders watched the previous commit's run and reported it as theirs. Check that the issue is closed and Done on the Project (`gh issue view <n> --json state,projectItems`): the Project's close automation left #134 and #39 In progress.
- **Wall time:** a long gap between a CALL and its RESULT on an edit is usually the guard waiting for the operator, not the builder. #17 and #39 together waited 49 minutes on protected-path prompts. Report those gaps separately from the builder's own time.
- **Where it departed from the instructions,** even sensibly. A sensible departure means the instruction was wrong for this case: fix the instruction.
- **Cost:** the header's numbers, or `pnpm pi:usage` inside the container. Expect a cache miss after each long operator pause, since the provider's cache expires. Misses without a pause, or a hit rate well under 90%, mean something broke the prompt prefix: look for dates or other changing text in `AGENTS.md` or the prompt.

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

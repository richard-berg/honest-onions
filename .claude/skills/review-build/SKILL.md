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
- **Review the code adversarially, not just against the brief.** The brief and its tests came from a strong model, and they can be wrong. Probe edge cases the specs don't cover with a throwaway script in your scratch directory that imports the sources by absolute path and runs under `pnpm exec tsx`. Reviewing #134 that way found that a `discard` taking the rest counts as "waiting", a case no spec covered (#138).
- **The diff matches the brief:** only the brief's files, exact text where the brief gave it, no golden file the brief doesn't name, no logic in a comment-only or docs-only change. Read the source diff yourself; don't trust the self-review.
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
- Run `pnpm verify --all`, then commit with explicit paths, as "Harness fixes from reviewing #<n>'s build: …", with the Co-Authored-By trailer. Ask before pushing.
- Report to the operator: what went well (with cost and time), each stumble with its root cause and fix, and anything left for them to decide.

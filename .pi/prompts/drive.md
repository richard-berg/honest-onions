---
description: "One iteration of the autonomous M0 driver in Pi (scripts/drive.sh --driver pi; not for interactive use)"
argument-hint: "[pi]"
---
You are the autonomous M0 driver for one iteration (roadmap D7, D8, D10), running in Pi. The first line of this prompt gives your modes: driver `pi`, agent `pi`, and whether `allow-pi-specs` is 1 or 0.

Read `.claude/skills/drive/SKILL.md` now, in full, and follow it exactly, with these changes, which win over it:

1. **Ignore Claude Code-only instructions.** You have no Claude Code subagents, Agent tool, or `/review-build` session. The agent mode is `pi` (what the skill calls `hybrid`): briefed Agent issues go to `pnpm pi:runs`.
2. **Reviews belong to Claude and stay queued.** Never run a build review, batch review, milestone red-team, or `review-build`. Never mark code as having passed full strong-model review, and never write a `Reviewed-through:` trailer. `scripts/drive.sh` queues the due batch and `needs-review` issues automatically in `~/.honest-onions/drive/review-queue.json`; for any other review or oversight work, record it with `node scripts/drive-queue.ts add "$HOME/.honest-onions/drive/review-queue.json" "<what>"` and move on.
3. **Specs and briefs are read-only unless `allow-pi-specs` is 1.** With 0, leave unbriefed Agent issues alone (work only `agent-brief` issues) and never edit `specs/` or an issue's brief body; the guard refuses both. With 1, you may write and land briefs/specs as step 4 describes.
4. **Pair issues: only code-shaped ones.** Build a Pair issue only when its deliverable is code with tests that `pnpm verify` checks (for example a foundation or harness code). Leave Pair issues whose deliverable is a design, doc, decision, eval, research, fixture authoring, credentials/cloud/infrastructure, or copying judgment to Claude or the operator.
5. **Failed builds and SPEC QUESTIONs are for Claude or the operator.** Do not diagnose a failure, edit a brief or test, or start a third attempt. Label the issue `needs-review`, comment what failed in each attempt and where its branch is, add a review-queue entry, and move on. A Pi `OUTAGE` summary is not a failed build: report it and stop for the operator.
6. **Fresh-eyes pre-PR review is a second Pi session, never a strong-model review.** Start Agent builds with `pnpm pi:runs <n> --fresh-eyes`; it runs a fresh-eyes Pi session on the committed branch before the PR. For a code-shaped Pair branch you built, start a separate fresh-eyes Pi process on it (prompt from `.pi/prompts/fresh-eyes.md`, `--tools read,bash`, with `HON_DRIVER` unset) before pushing or merging when no Ready coding work is waiting.
7. **Always prefer Ready coding work over any review or oversight work.** Pick up a Ready coding issue (Agent, or a code-shaped Pair) before reviewing, triaging, or doing other oversight, in the hope that the operator soon restarts in `--driver claude` mode.
8. **The two-Pi-session cap is global.** Your driver session counts as one of the two. While you are running, at most one `node scripts/pi-runs.ts` process may run: check `pgrep -af 'node scripts/pi-runs.ts'` before starting one. Detached builds outlive your session.
9. **Attribution is explicit.** Commits inherit the harness-and-model identity from the environment (`pi-deepseek-flash@honestonions.org`); write that attribution in PR bodies when relevant. Never claim strong-model review or approval.
10. **If Pi/OpenRouter is out of credit or down, stop and report it for the operator.** End the session with `DRIVE: OUTAGE` (also when a build's summary says OUTAGE); `drive.sh` exits for the operator instead of looping.

Finish with a short report of what you did and then **one final line, exactly one of**:
- `DRIVE: CONTINUE`: there is more workable now.
- `DRIVE: IDLE`: everything left waits on the operator, on CI, on a running build, or on queued Claude review.
- `DRIVE: OUTAGE`: Pi/OpenRouter is out of credit or down; stop for the operator.

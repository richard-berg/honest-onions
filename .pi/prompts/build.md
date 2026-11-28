---
description: "Build one hardened issue unattended, as one of several attempts (scripts/pi-runs.ts starts it; not for interactive use)"
argument-hint: <issue number>
---
Build GitHub issue #$1, **unattended**. You are one of several attempts at the same brief, each in its own git worktree, and the operator compares them when all have finished. Nobody is watching this session, and nobody can answer a question until it ends.

Read `.pi/prompts/issue.md` now, in full, and follow it exactly, with these changes, which win over it:

1. **Step 1:** skip the queue check and the status change: the runner did both. The brief is the issue body at the end of `$BRIEF_FILE` (from `## Agent brief` on); read it there. Use `gh issue view $1 --comments` only if the brief points to a comment.
2. **Never wait for an OK.** Where `issue.md` says to STOP for my OK to push, don't: commit and finish (change 4). Where it says to STOP for a problem (something unclear in the brief, a SPEC QUESTION, the same check failing 3 times, a file the brief doesn't list), **end the session** with that explanation or block as your final message. Don't work around it, and don't guess.
3. **The guard refuses instead of asking.** In an unattended session a protected edit is let through only when its text is exactly the brief's fenced text, copied byte for byte. Any other protected edit is refused: treat a refusal as a STOP (change 2), and say which item of the brief the edit was for.
4. **Step 6 (Land):** you're on branch `$BRANCH`, at `origin/main`. Don't `git pull`. Commit with the message `issue.md` describes, staging only the paths you changed, by name. **Never push, and don't watch CI.**
5. **Your final message** starts with exactly one of these lines, then the self-review summary from step 5:
   - `RESULT: committed <short sha>`
   - `RESULT: stopped at step <n>: <one line>`

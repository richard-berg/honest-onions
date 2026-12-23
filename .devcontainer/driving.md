# Watching the driver

How to watch `pnpm drive` (roadmap D7, D8) and find what needs you. Setup and how the loop works: `README.md`, "Driving M0". Run the log commands in a VS Code terminal attached to the container; the `gh` commands work on the host too.

## Is it running, and what is it doing?

```bash
tail -f ~/.claude/drive-logs/drive.log      # one line per session
```

| Line | Meaning |
|---|---|
| `exit 0, DRIVE: CONTINUE` | Normal; the next iteration starts at once. |
| `exit 0, DRIVE: IDLE` | Everything left waits on you, on CI, or on a Pi build. It waits up to 30 minutes, less if a running build finishes first. |
| `no DRIVE line` | The session crashed or ended early. Read its transcript (below). |
| `usage limit or throttling; sleeping … min` | The Claude usage window is used up; it wakes when the window resets. Nothing to do. |
| `review exit …: landed` | An Opus review finished and its PR merged. |
| `skipping reviews of that scope…` | A review failed twice. Read the `-review` transcripts. |
| `couldn't update main` | The clone is stuck: a pull conflict, or VS Code's credentials went away. |

**A session's final report** (each log line names its transcript; reviews have `-review` in the name):

```bash
jq -r 'select(.type == "result") | .result' ~/.claude/drive-logs/<time>.jsonl
```

## What needs you

```bash
gh issue list --label needs-operator                  # questions, each with options and a recommendation
pwsh scripts/agent-queue.ps1 -Executor Operator       # your tasks (#146, #155, …)
```

To answer a `needs-operator` issue, comment your decision on it, then `gh issue edit <n> --remove-label needs-operator`. A later iteration picks it up.

## What's stuck

```bash
gh issue list --label needs-review                    # failed its attempt and its retry; Opus reviews it next
pwsh scripts/agent-queue.ps1 -Executor Any -Status 'In progress'   # In progress with no PR for a day: the build died
gh pr list                                            # red or long-pending PRs
pwsh scripts/agent-queue.ps1 -Blocked                 # what waits on what
```

Pi's builds:

```bash
pgrep -af "^node scripts/pi-runs.ts"                  # builds running now, detached (at most --parallel, 2 by default)
pgrep -af "pi -p"                                     # attempts running now
cat ~/.pi/agent/runs/launch-<issue>.log               # a detached build's own output
ls -t ~/.pi/agent/runs/ | head                        # latest runs
cat ~/.pi/agent/runs/<issue>-<time>/summary.txt       # the PR, or why none and what's next; each attempt's final message is <k>.out
```

## Progress and spend

```bash
git log --oneline origin/main -20                     # what landed
pnpm pi:usage --since <YYYY-MM-DD>                    # DeepSeek cost per issue
pnpm claude:usage                                     # Claude cost per driver and review session
```

In the container, `pnpm claude:usage` reads the driver's sessions; on the host, your own. For what's left of the subscription window, run `/usage` in an interactive `claude`.

## Steering

- **Stop:** `touch ~/.claude/drive-logs/STOP`. It finishes the current session first. Ctrl+C stops it at once, but can leave a branch half done.
- **Change the workflow:** stop it, then `pnpm drive --workflow claude` (Claude Code subagents build) or `--workflow hybrid` (Pi builds, the default). Either one finishes what the other left open.
- **Change models:** stop it, then `DRIVE_MODEL=… DRIVE_REVIEW_MODEL=… pnpm drive` (all its settings: `README.md`, "Driving M0").
- **Keep the VS Code window attached:** git and `gh` borrow its credentials. Detached, the log says `couldn't update main` every 10 minutes until you reattach.

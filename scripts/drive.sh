#!/usr/bin/env bash
# The M0 driver (roadmap D7, D8, D10): one `/drive` iteration per fresh Claude Code session, repeated until stopped.
# Run it in the devcontainer, in a VS Code terminal (git and gh borrow VS Code's forwarded credentials):
#   pnpm drive [--workflow hybrid|claude] [--parallel 2]
# Stop it with: touch ~/.claude/drive-logs/STOP  (it finishes the session). Only one runs at a time: a second exits 1.
# The workflow says who builds Agent issues: hybrid (the default) briefs them for Pi (pnpm pi:runs); claude hands them to
# Claude Code's own subagents (.claude/agents/builder.md, build-reviewer.md), on the driver's model, with no briefs.
# --parallel is how many Agent issues build at once: Pi builds in hybrid, builder subagents in claude.
# Between iterations, when a review is due (scripts/agent-merge.ts --review-due: 10 builds by Pi or the driver since
# the last one) or a build is labeled needs-review, it runs one `/review-build` session on the review model instead.
# Env: DRIVE_WORKFLOW and DRIVE_PARALLEL (the same choices; the options win), DRIVE_MODEL (default sonnet), DRIVE_REVIEW_MODEL (default
# opus), DRIVE_MAX_USD (per-session API cap; only applies to API-key billing).
# Each session runs with permissions bypassed: the container is the sandbox, and scripts/driver-guard.ts
# (loaded through .claude/driver-settings.json) refuses pushes to main, force-pushes, and operator-only gh calls.
# That file also keeps what the driver never uses out of its context (claude.ai connectors, synced plugins and skills,
# bundled skills, spare tools and agents). A Claude feature a skill starts to need has to come off its lists.
set -u

usage() {
  echo "usage: pnpm drive [--workflow hybrid|claude] [--parallel <builds at once, 1 to 9>]" >&2
  exit 2
}
args=("$@")
workflow="${DRIVE_WORKFLOW:-hybrid}"
parallel="${DRIVE_PARALLEL:-2}"
while [ $# -gt 0 ]; do
  case "$1" in
    --workflow) [ $# -ge 2 ] || usage; workflow="$2"; shift 2 ;;
    --workflow=*) workflow="${1#*=}"; shift ;;
    --parallel) [ $# -ge 2 ] || usage; parallel="$2"; shift 2 ;;
    --parallel=*) parallel="${1#*=}"; shift ;;
    *) usage ;;
  esac
done
case "$workflow" in hybrid | claude) ;; *) usage ;; esac
case "$parallel" in [1-9]) ;; *) usage ;; esac

LOGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/drive-logs"
mkdir -p "$LOGS"

# One driver at a time: two would share this checkout, the STOP file, and the same issues. flock runs this script
# again and holds the lock until it ends, however it ends. -o keeps the lock from the detached Pi builds, which
# outlive the driver and would otherwise block the next one.
if [ -z "${DRIVE_LOCKED:-}" ]; then
  DRIVE_LOCKED=1 flock --nonblock --close --conflict-exit-code 75 "$LOGS/lock" bash "$0" ${args[@]+"${args[@]}"}
  code=$?
  [ "$code" -eq 75 ] || exit "$code"
  echo "drive: another driver is already running. To stop it after its session: touch $LOGS/STOP" >&2
  exit 1
fi
unset DRIVE_LOCKED # or a driver started from inside a session would skip the lock

cd "$(git rev-parse --show-toplevel)"

STOP="$LOGS/STOP"
rm -f "$STOP"

export HO_DRIVER=1
# The driver's commits are told apart from Pi's; agent:merge counts both toward the review cadence.
export GIT_AUTHOR_NAME="Honest Onions driver (Claude)" GIT_AUTHOR_EMAIL="driver@honestonions.org"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

# By default `claude -p` drops a subagent that is still working 10 minutes after the main session has nothing else to do.
# A build takes longer; an hour still ends one that hangs.
export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000

say() { echo "$(date -u +%FT%TZ) drive: $*" | tee -a "$LOGS/drive.log"; }

# Runs one Claude Code session: $1 the model, $2 the prompt, $3 the log's suffix. Sets $code and $tail_text.
session() {
  log="$LOGS/$(date -u +%Y%m%dT%H%M%SZ)$3.jsonl"
  say "session ($1) -> $log"
  claude -p "$2" \
    --model "$1" \
    --dangerously-skip-permissions \
    --settings .claude/driver-settings.json \
    ${DRIVE_MAX_USD:+--max-budget-usd "$DRIVE_MAX_USD"} \
    --output-format stream-json --verbose >"$log" 2>&1
  code=$?
  tail_text=$(tail -c 6000 "$log")
}

# Out of credits or throttled: sleep until the reset time the message gives ("resets 2:40am (UTC)"), plus a minute,
# or an hour when it gives none. Returns 1 when that wasn't the problem.
limited() {
  grep -qiE 'usage.?limit|rate.?limit|hit your [^ ]+ limit|overloaded|credit balance' <<<"$tail_text" || return 1
  local reset at now wait=3600
  reset=$(grep -oE 'resets [0-9]{1,2}(:[0-9]{2})?[ap]m \(UTC\)' <<<"$tail_text" | tail -1 | sed -E 's/^resets (.*) \(UTC\)$/\1/')
  if [ -n "$reset" ] && at=$(date -u -d "$reset" +%s 2>/dev/null); then
    now=$(date -u +%s)
    # Just past (a clock a little off): try again in a minute. Long past: it means that time tomorrow.
    if [ "$at" -le "$now" ] && [ $((now - at)) -lt 3600 ]; then at=$now; elif [ "$at" -le "$now" ]; then at=$((at + 86400)); fi
    wait=$((at - now + 60))
  fi
  say "usage limit or throttling; sleeping $((wait / 60)) min"
  sleep "$wait"
}

# What a review must cover now: a due batch ("the builds since <sha>") and the issues labeled needs-review.
# Prints nothing when no review is needed.
review_scope() {
  local since failed
  since=$(node scripts/agent-merge.ts --review-due 2>/dev/null) || since=""
  failed=$(gh issue list --label needs-review --state open --json number --jq 'map("#\(.number)") | join(" ")' 2>/dev/null) || failed=""
  echo "${since:+the builds since $since}${since:+${failed:+, and }}${failed:+the failed builds of $failed}"
}

# Nothing workable: wait up to 30 minutes, but go again as soon as one of the running Pi builds finishes, since
# its PR is new work. Builds run detached (pnpm pi:runs, .claude/skills/drive step 4), so they outlive sessions.
idle() {
  local before now
  before=$(pgrep -fc 'node scripts/pi-runs.ts') || before=0
  for _ in $(seq 60); do
    sleep 30
    now=$(pgrep -fc 'node scripts/pi-runs.ts') || now=0
    [ "$now" -lt "$before" ] && return
  done
}

say "workflow: $workflow, up to $parallel builds at once"
failed_scope="" failures=0
while [ ! -e "$STOP" ]; do
  # A session can end mid-edit (the usage limit ends it at any moment). Keep what it left, out of the way, so main
  # can update; its committed work is on its drive/<n> branch, where the next session finds it.
  if [ -n "$(git status --porcelain)" ]; then
    git stash push -q --include-untracked -m "drive.sh: left uncommitted on $(git branch --show-current) before $(date -u +%FT%TZ)" &&
      say "the last session left uncommitted changes: stashed (git stash list)"
  fi
  if ! { git switch -q main && git pull -q --rebase && pnpm install --frozen-lockfile --silent; }; then
    say "couldn't update main; retrying in 10 min"
    sleep 600
    continue
  fi

  scope=$(review_scope)
  # A review of the same scope that failed twice is skipped until the scope changes, so it can't burn the review model.
  if [ -n "$scope" ] && { [ "$scope" != "$failed_scope" ] || [ "$failures" -lt 2 ]; }; then
    session "${DRIVE_REVIEW_MODEL:-opus}" \
      "/review-build $scope. You were started by scripts/drive.sh: follow \"Run by the driver\"." "-review"
    git pull -q --rebase
    if [ "$(review_scope)" != "$scope" ]; then
      say "review exit $code: landed"
    elif ! limited; then
      if [ "$scope" = "$failed_scope" ]; then failures=$((failures + 1)); else failures=1 failed_scope=$scope; fi
      say "review exit $code, but $scope still needs one (failure $failures)"
      [ "$failures" -ge 2 ] && say "skipping reviews of that scope until it changes: read the -review logs"
      sleep 300
    fi
    continue
  fi

  session "${DRIVE_MODEL:-sonnet}" "/drive $workflow $parallel" ""
  # The skill ends every iteration with one DRIVE: line (.claude/skills/drive/SKILL.md, "End").
  status=$(grep -o 'DRIVE: [A-Z]*' <<<"$tail_text" | tail -1)
  say "exit $code, ${status:-no DRIVE line}"
  case "$status" in
    "DRIVE: IDLE") idle ;;       # nothing workable: everything left waits on the operator, CI, or a build
    "DRIVE: CONTINUE") ;;        # go again right away
    *) limited || sleep 300 ;;   # a crash or a missing DRIVE line: back off, then try again
  esac
done
say "stopped ($STOP)"

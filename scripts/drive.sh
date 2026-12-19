#!/usr/bin/env bash
# The M0 driver (roadmap D7, D8): one `/drive` iteration per fresh Claude Code session, repeated until stopped.
# Run it in the devcontainer, in a VS Code terminal (git and gh borrow VS Code's forwarded credentials):
#   pnpm drive            # stop with: touch ~/.claude/drive-logs/STOP  (it finishes the current session)
# Between iterations, when a review is due (scripts/agent-merge.ts --review-due: 10 builds by Pi or the driver since
# the last one) or a build is labeled needs-review, it runs one `/review-build` session on the review model instead.
# Env: DRIVE_MODEL (default sonnet), DRIVE_REVIEW_MODEL (default opus), DRIVE_MAX_USD (per-session API cap; only
# applies to API-key billing).
# Each session runs with permissions bypassed: the container is the sandbox, and scripts/driver-guard.ts
# (loaded through .claude/driver-settings.json) refuses pushes to main, force-pushes, and operator-only gh calls.
set -u
cd "$(git rev-parse --show-toplevel)"

LOGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/drive-logs"
mkdir -p "$LOGS"
STOP="$LOGS/STOP"
rm -f "$STOP"

export HO_DRIVER=1
# The driver's commits are told apart from Pi's; agent:merge counts both toward the review cadence.
export GIT_AUTHOR_NAME="Honest Onions driver (Claude)" GIT_AUTHOR_EMAIL="driver@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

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

# Out of credits or throttled: wait an hour for the window to reset. Returns 1 when that wasn't the problem.
limited() {
  grep -qiE 'usage limit|rate.?limit|overloaded|credit balance' <<<"$tail_text" || return 1
  say "usage limit or throttling; sleeping an hour"
  sleep 3600
}

# What a review must cover now: a due batch ("the builds since <sha>") and the issues labeled needs-review.
# Prints nothing when no review is needed.
review_scope() {
  local since failed
  since=$(node scripts/agent-merge.ts --review-due 2>/dev/null) || since=""
  failed=$(gh issue list --label needs-review --state open --json number --jq 'map("#\(.number)") | join(" ")' 2>/dev/null) || failed=""
  echo "${since:+the builds since $since}${since:+${failed:+, and }}${failed:+the failed builds of $failed}"
}

failed_scope="" failures=0
while [ ! -e "$STOP" ]; do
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

  session "${DRIVE_MODEL:-sonnet}" "/drive" ""
  # The skill ends every iteration with one DRIVE: line (.claude/skills/drive/SKILL.md, "End").
  status=$(grep -o 'DRIVE: [A-Z]*' <<<"$tail_text" | tail -1)
  say "exit $code, ${status:-no DRIVE line}"
  case "$status" in
    "DRIVE: IDLE") sleep 1800 ;; # nothing workable: everything left waits on the operator or on CI
    "DRIVE: CONTINUE") ;;        # go again right away
    *) limited || sleep 300 ;;   # a crash or a missing DRIVE line: back off, then try again
  esac
done
say "stopped ($STOP)"

#!/usr/bin/env bash
# The M0 driver (roadmap D7): one `/drive` iteration per fresh Claude Code session, repeated until stopped.
# Run it in the devcontainer, in a VS Code terminal (git and gh borrow VS Code's forwarded credentials):
#   pnpm drive            # stop with: touch ~/.claude/drive-logs/STOP  (it finishes the current iteration)
# Env: DRIVE_MODEL (default opus), DRIVE_MAX_USD (per-iteration API cap; only applies to API-key billing).
# Each session runs with permissions bypassed: the container is the sandbox, and scripts/driver-guard.ts
# (loaded through .claude/driver-settings.json) refuses pushes to main, force-pushes, and operator-only gh calls.
set -u
cd "$(git rev-parse --show-toplevel)"

LOGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/drive-logs"
mkdir -p "$LOGS"
STOP="$LOGS/STOP"
rm -f "$STOP"

export HO_DRIVER=1
# The driver's commits are told apart from Pi's (agent:merge counts Pi's builds by email).
export GIT_AUTHOR_NAME="Honest Onions driver (Claude)" GIT_AUTHOR_EMAIL="driver@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

while [ ! -e "$STOP" ]; do
  if ! { git switch -q main && git pull -q --rebase && pnpm install --frozen-lockfile --silent; }; then
    echo "$(date -u +%FT%TZ) drive: couldn't update main; retrying in 10 min" | tee -a "$LOGS/drive.log"
    sleep 600
    continue
  fi
  log="$LOGS/$(date -u +%Y%m%dT%H%M%SZ).jsonl"
  echo "$(date -u +%FT%TZ) drive: iteration -> $log" | tee -a "$LOGS/drive.log"
  claude -p "/drive" \
    --model "${DRIVE_MODEL:-opus}" \
    --dangerously-skip-permissions \
    --settings .claude/driver-settings.json \
    ${DRIVE_MAX_USD:+--max-budget-usd "$DRIVE_MAX_USD"} \
    --output-format stream-json --verbose >"$log" 2>&1
  code=$?
  tail_text=$(tail -c 6000 "$log")
  # The skill ends every iteration with one DRIVE: line (.claude/skills/drive/SKILL.md, "End").
  status=$(grep -o 'DRIVE: [A-Z]*' <<<"$tail_text" | tail -1)
  echo "$(date -u +%FT%TZ) drive: exit $code, ${status:-no DRIVE line}" | tee -a "$LOGS/drive.log"
  case "$status" in
    "DRIVE: IDLE") sleep 1800 ;;     # nothing workable: everything left waits on the operator or on CI
    "DRIVE: CONTINUE") ;;            # go again right away
    *)
      if grep -qiE 'usage limit|rate.?limit|overloaded|credit balance' <<<"$tail_text"; then
        sleep 3600                     # out of credits or throttled: wait for the window to reset
      else
        sleep 300                      # a crash or a missing DRIVE line: back off, then try again
      fi
      ;;
  esac
done
echo "$(date -u +%FT%TZ) drive: stopped ($STOP)" | tee -a "$LOGS/drive.log"

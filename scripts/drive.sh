#!/usr/bin/env bash
# The M0 driver (roadmap D7, D8, D10): one fresh driver session per iteration, repeated until stopped.
# Run it in the devcontainer, in a VS Code terminal (git and gh borrow VS Code's forwarded credentials):
#   pnpm drive [--driver claude|pi] [--agent pi|claude] [--parallel 2] [--allow-pi-specs]
#   # stop with: touch ~/.honest-onions/drive/STOP  (it finishes the session)
# --driver picks who runs the loop: claude (default) or pi. --agent picks who builds Agent issues: pi (default,
# from a brief) or claude (Claude Code subagents). --driver pi --agent claude is not supported. --driver pi
# keeps specs/ and issue briefs read-only unless --allow-pi-specs is passed. In Pi mode reviews are queued in
# ~/.honest-onions/drive/review-queue.json, not skipped and never run by Pi; a Pi outage exits for the operator.
# --parallel is how many Agent issues build at once.
# Env: DRIVE_DRIVER, DRIVE_AGENT, DRIVE_PARALLEL, DRIVE_ALLOW_PI_SPECS (the same choices; options win), DRIVE_MODEL (default
# sonnet), DRIVE_REVIEW_MODEL (default opus), DRIVE_MAX_USD (per-session API cap; only applies to API-key
# billing), PI_MODEL (default deepseek-flash-latest), PI_DRIVER_MODEL, PI_BUILD_MODEL, PI_REVIEW_MODEL.
# Each session runs with permissions bypassed: the container is the sandbox, and scripts/driver-guard.ts
# refuses pushes to main, force-pushes, operator-only gh calls, and (for Pi) spec/brief edits without
# --allow-pi-specs.
set -u

usage() {
  echo "usage: pnpm drive [--driver claude|pi] [--agent pi|claude] [--parallel <builds at once, 1 to 9>] [--allow-pi-specs]" >&2
  exit 2
}
args=("$@")
driver="${DRIVE_DRIVER:-claude}"
parallel="${DRIVE_PARALLEL:-2}"
agent="${DRIVE_AGENT:-pi}"
allow_pi_specs="${DRIVE_ALLOW_PI_SPECS:-0}"
while [ $# -gt 0 ]; do
  case "$1" in
    --driver) [ $# -ge 2 ] || usage; driver="$2"; shift 2 ;;
    --driver=*) driver="${1#*=}"; shift ;;
    --agent) [ $# -ge 2 ] || usage; agent="$2"; shift 2 ;;
    --agent=*) agent="${1#*=}"; shift ;;
    --workflow) [ $# -ge 2 ] || usage; case "$2" in hybrid) agent=pi ;; claude) agent=claude ;; *) usage ;; esac; shift 2 ;;
    --workflow=*) case "${1#*=}" in hybrid) agent=pi ;; claude) agent=claude ;; *) usage ;; esac; shift ;;
    --parallel) [ $# -ge 2 ] || usage; parallel="$2"; shift 2 ;;
    --parallel=*) parallel="${1#*=}"; shift ;;
    --allow-pi-specs) allow_pi_specs=1; shift ;;
    *) usage ;;
  esac
done
case "$driver" in claude | pi) ;; *) usage ;; esac
case "$agent" in pi | claude) ;; *) usage ;; esac
case "$parallel" in [1-9]) ;; *) usage ;; esac
if [ "$driver" = pi ] && [ "$agent" = claude ]; then
  echo "pnpm drive: --driver pi --agent claude is not supported (Pi cannot drive Claude Code's subagents)" >&2
  exit 2
fi
case "$allow_pi_specs" in 0 | 1) ;; *) allow_pi_specs=1 ;; esac

STATE="${HOME}/.honest-onions/drive"
LOGS="$STATE"
QUEUE="$STATE/review-queue.json"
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
# By default `claude -p` drops a subagent that is still working 10 minutes after the main session has nothing else to do.
# A build takes longer; an hour still ends one that hangs.
export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000

say() { echo "$(date -u +%FT%TZ) drive: $*" | tee -a "$LOGS/drive.log"; }

# Runs one Claude Code session: $1 the model, $2 the prompt, $3 the log's suffix. Sets $code and $tail_text.
session_claude() {
  local model="$1" prompt="$2" suffix="$3" who_name who_email
  log="$LOGS/$(date -u +%Y%m%dT%H%M%SZ)$suffix.log"
  IFS=$'\t' read -r who_name who_email < <(node scripts/identity.ts claude driver "$model")
  say "session (claude:$model) -> $log"
  env GIT_AUTHOR_NAME="$who_name" GIT_AUTHOR_EMAIL="$who_email" \
    GIT_COMMITTER_NAME="$who_name" GIT_COMMITTER_EMAIL="$who_email" \
    claude -p "$prompt" \
    --model "$model" \
    --dangerously-skip-permissions \
    --settings .claude/driver-settings.json \
    ${DRIVE_MAX_USD:+--max-budget-usd "$DRIVE_MAX_USD"} \
    --output-format stream-json --verbose >"$log" 2>&1
  code=$?
  tail_text=$(tail -c 6000 "$log")
}

# Runs one Pi driver session with a fresh session directory. Sets $code and $tail_text.
session_pi() {
  local model="${PI_DRIVER_MODEL:-${PI_MODEL:-deepseek-flash-latest}}" who_name who_email
  local stamp prompt_file session_dir
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  log="$LOGS/$stamp-drive.log"
  session_dir="${HOME}/.pi/agent/sessions/drive/$stamp"
  prompt_file="$LOGS/.drive-prompt-$$.md"
  {
    printf 'Driver: pi. Agent: pi. Allow-pi-specs: %s.\n\n' "$allow_pi_specs"
    node -e 'const fs=require("fs");const t=fs.readFileSync(process.argv[1],"utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,"");process.stdout.write(t)' .pi/prompts/drive.md
  } >"$prompt_file"
  IFS=$'\t' read -r who_name who_email < <(node scripts/identity.ts pi driver "$model")
  say "session (pi:$model) -> $log"
  env HON_DRIVER=1 HON_ALLOW_PI_SPECS="$allow_pi_specs" \
    GIT_AUTHOR_NAME="$who_name" GIT_AUTHOR_EMAIL="$who_email" \
    GIT_COMMITTER_NAME="$who_name" GIT_COMMITTER_EMAIL="$who_email" \
    pi --approve -e .pi/extensions/guard/index.ts -p \
    --session-dir "$session_dir" \
    --model "$model" \
    "$(cat "$prompt_file")" >"$log" 2>&1
  code=$?
  tail_text=$(tail -c 6000 "$log")
  rm -f "$prompt_file"
}

# A Pi outage is not a build failure: stop and tell the operator instead of looping.
pi_outage() {
  grep -qiE '402 Payment Required|insufficient.?credit|out of credit|credit balance|rate.?limit|too many requests|overloaded|"(errorMessage|error)":"[^"]*(402|429|5[0-9][0-9])|ENOTFOUND|ECONNREFUSED|ECONNRESET|socket hang up' <<<"$tail_text"
}

# Out of credits or throttled (Claude): sleep until the reset time the message gives ("resets 2:40am (UTC)"), plus
# a minute, or an hour when it gives none. Returns 1 when that wasn't the problem.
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

queue_add() { node scripts/drive-queue.ts add "$QUEUE" "$1"; }
queue_list() { node scripts/drive-queue.ts list "$QUEUE" 2>/dev/null || true; }

running_builds() { pgrep -fc 'node scripts/pi-runs.ts' || true; }

# Nothing workable: wait up to 30 minutes, but go again as soon as one of the running Pi builds finishes, since
# its PR is new work. Builds run detached (pnpm pi:runs, .pi/prompts/drive.md step 4), so they outlive sessions.
idle() {
  local before now
  before=$(running_builds)
  for _ in $(seq 60); do
    sleep 30
    now=$(running_builds)
    [ "$now" -lt "$before" ] && return
  done
}

say "driver: $driver, agent: $agent, up to $parallel builds at once, allow-pi-specs: $allow_pi_specs"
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
  if [ "$driver" = pi ]; then
    if [ -n "$scope" ]; then
      queue_add "$scope"
      say "review queued for Claude: $scope"
    fi
    session_pi
    # The prompt ends every iteration with one DRIVE: line (.claude/skills/drive/SKILL.md, "End").
    status=$(grep -o 'DRIVE: [A-Z]*' <<<"$tail_text" | tail -1)
    say "exit $code, ${status:-no DRIVE line}"
    case "$status" in
      "DRIVE: CONTINUE") ;;
      "DRIVE: OUTAGE")
        say "Pi/OpenRouter unavailable; exiting for the operator"
        exit 1
        ;;
      "DRIVE: IDLE")
        if [ "$(running_builds)" -gt 0 ]; then
          idle
        else
          pending=$(queue_list)
          if [ -n "$pending" ]; then
            say "only queued Claude review remains:"
            while IFS= read -r line; do [ -n "$line" ] && say "  $line"; done <<<"$pending"
            say "exiting for the operator; restart in Claude mode to review"
            exit 0
          fi
          idle
        fi
        ;;
      *)
        if [ "$code" -eq 127 ]; then
          say "pi command not found; exiting for the operator"
          exit 1
        fi
        if pi_outage; then
          say "Pi/OpenRouter unavailable; exiting for the operator"
          exit 1
        fi
        sleep 300
        ;;
    esac
    continue
  fi

  # A review of the same scope that failed twice is skipped until the scope changes, so it can't burn the review model.
  if [ -n "$scope" ] && { [ "$scope" != "$failed_scope" ] || [ "$failures" -lt 2 ]; }; then
    session_claude "${DRIVE_REVIEW_MODEL:-opus}" \
      "/review-build $scope. You were started by scripts/drive.sh: follow \"Run by the driver\"." "-review"
    git pull -q --rebase
    if [ "$(review_scope)" != "$scope" ]; then
      say "review exit $code: landed"
      node scripts/drive-queue.ts resolve "$QUEUE" "$scope"
    elif ! limited; then
      if [ "$scope" = "$failed_scope" ]; then failures=$((failures + 1)); else failures=1 failed_scope=$scope; fi
      say "review exit $code, but $scope still needs one (failure $failures)"
      [ "$failures" -ge 2 ] && say "skipping reviews of that scope until it changes: read the -review logs"
      sleep 300
    fi
    continue
  fi

  session_claude "${DRIVE_MODEL:-sonnet}" "/drive $agent $parallel" ""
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

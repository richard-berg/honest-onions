---
name: drive
description: 'One iteration of the autonomous M0 driver (roadmap D7, D8, D10): land green PRs, retry a failed build once, build agent issues (with Pi, or with Claude Code subagents when agent is claude), build one code-shaped Pair issue yourself, and file what needs the operator. Run by scripts/drive.sh in the devcontainer, one fresh session per iteration; the operator can also run /drive by hand.'
argument-hint: "[pi | claude] [builds at once]"
---

# Drive M0 forward, one iteration

These role and branch permissions apply only to an explicitly authorized driver run. They never apply to a supervisor job or a general coding session. Respect the operator's narrower permissions.

- **The driver** (roadmap D7, D11): an autonomous session in the devcontainer (`pnpm drive`) works through the backlog: `--driver claude|pi` chooses the driver harness (default `claude`) and `--agent pi|claude` chooses who builds Agent issues (default `pi`; `--driver pi --agent claude` is refused). A Claude driver briefs issues and runs Pi, or builds with its own subagents (`--agent claude`), builds Pair issues itself, and merges green PRs. A Pi driver handles the same duties but queues reviews for Claude (never runs `review-build` and never claims a strong-model review), keeps `specs/` and issue briefs read-only unless `--allow-pi-specs` is passed, builds only code-shaped Pair issues, never changes the harness, golden data, or the format, and exits on a Pi outage. Commits use harness-and-model identities (`scripts/identity.ts`). The driver pushes only its own branches (`drive/<n>`, `specs/…`), never `main` (`scripts/driver-guard.ts`), and asks the operator only for a real decision or an intractable problem, by labeling the issue `needs-operator`.
- **The harness is frozen.** Change the prompts, skills, guard, or gates only for a build that failed (it stopped and needed the operator, wrong code landed, or CI went red) or a stumble seen in 3 or more builds (`.claude/skills/review-build`).

The protected paths listed in AGENTS.md remain subject to operator authorization. Keep the harness frozen except for a failed build or a problem seen in at least three builds. Retain all required reviews.

Stop and escalate if the same check fails three times. Use the dedicated builder instructions for the brief and provided tests.

You are the driver (roadmap D7, 2026-12-19): an autonomous strong-model session in the devcontainer. The operator wants M0 as fast as machines and credits allow, every epic in scope, and to be asked **only for a real decision or an intractable problem**. You run with permissions bypassed; `scripts/driver-guard.ts` refuses pushes to `main`, force-pushes, and operator-only `gh` calls. Everything lands through a PR whose CI is green. A fresh session runs each iteration, so nothing carries over except git, GitHub, and the files below.

**This session's agent mode and build limit: "$ARGUMENTS"** (D10). The number is the **build limit**, how many Agent builds may run at once; with no number it's 2, and with no mode it's `pi`. The mode decides only who builds **Agent** issues:
- **`pi`** (formerly `hybrid`): Pi does, from a brief you write: step 4. It builds every task and bug that a brief can pin down with tests, app code included, so most of your time goes to briefing, not building.
- **`claude`:** Claude Code subagents do, straight from the issue: step 4C instead of step 4. Write no briefs, and start no Pi builds. Steps 1–3 still finish what an earlier `pi` session left (green `pi/<n>` PRs, failed builds), except that a failed Pi build's retry goes to a `builder` (4C).

**Attribution:** commits use the harness-and-model identity from the environment (`scripts/identity.ts`), never a generic agent or driver address. Never say code passed full strong-model review unless an actual `review-build` session did it.

**One attempt, one retry, then escalate (D10).** Every Agent issue gets two builds at most, whoever builds it and however many sessions it takes. After the second fails, label it `needs-review` (step 3): never start a third yourself.

**Who does what (D8, 2026-12-19).** You usually run on Sonnet. Strong-model review is not yours: in a Claude driver's loop, `scripts/drive.sh` starts a `review-build` session on Opus between iterations when 10 builds (Pi's and yours) have landed since the last review, or when an issue is labeled `needs-review`. Never run `review-build` yourself.

Do **one unit of work** (the first step below that has work), then end (step 7). Don't start a second Pair task in one iteration: context is the limit.

## 0. Orient (a minute, no more)
- `git log --oneline -10`, `gh pr list --json number,title,headRefName,statusCheckRollup`, and `pwsh scripts/agent-queue.ps1` (the agent frontier) and `pwsh scripts/agent-queue.ps1 -Blocked`.
- `node scripts/drive-wait.ts main`: exit 1 means `main`'s last finished CI run or its last deploy failed (stderr says which). Fixing that is this iteration's unit of work: merge and build nothing else first. If the cause is outside the repo (the database, a secret, a quota), file it as `needs-operator`; when an open `needs-operator` issue already covers the failure, carry on. PRs don't run the deploy, so their checks stay green (#487 stopped the server from starting, and 9 more builds landed on it). Deploy is its own workflow, twice an hour (`gh run list --workflow Deploy`), and it retries a failed rollout twice, then waits for a commit that changes the image or how it's deployed. Never rerun a Deploy run: it refuses. After merging a fix, once `main`'s CI is green, start it with `gh workflow run deploy.yml --ref main` rather than wait.
- Skip every issue labeled `needs-operator` or `external`.
- **Order:** M0 milestone issues first (P0, then P1, …), then Phase R issues that block M0 (P0), then the rest of Phase R by priority.
- The Project's Executor says who builds: **Agent** = Pi or a subagent, by the agent mode; **Pair** = you (a Pi driver: only code-shaped Pair issues); **Operator** = only the operator (accounts, money, the family, their private data). Status hygiene is yours: when an issue's blockers are all closed, move it from Backlog to Ready (`pwsh scripts/agent-queue.ps1 -Issue <n> -SetStatus Ready`).
- **Pair is the exception (D8).** It's for: copying from another repository (the Tactus scaffold, #145); cloud, infrastructure, and credentials (#147); work whose deliverable is a design, a doc, a decision, an eval, or research; fixture authoring; the foundation that later app issues copy (#150, the web shell); the harness; and anything that edits `canonical.ts` or `schema.ts`, which a Pi builder's guard refuses. It's the same list in every mode. A Pair issue outside that list that a brief could pin down with tests: switch its Executor to Agent. An Agent issue that is really research or writing: switch it to Pair.

## 1. Land what's done
- `pnpm agent:merge`: it merges green `pi/<n>` PRs that match their briefs and sets them Done. For each **HOLD**, go to step 3 for that issue. Ignore its "time for a batch review" line: `drive.sh` handles that.
- Your own open PRs (`drive/<n>`, `specs/…`, subagents' builds included): if CI is green, `gh pr merge <pr> --squash --admin --subject "<the PR's title>" --delete-branch`, then set the issue Done. `main` takes one squashed commit per PR, and no merge commits. `--admin` is there because only an admin may update a branch; GitHub still refuses the merge unless the required checks pass. Give the subject: GitHub's own adds the PR's number, and a title must end in the issue's. Your account isn't the author of a squash commit, but its `Co-authored-by` trailer names you, and the review cadence reads that, so never pass `--body`. If CI is red, fix it on the branch (this is the unit of work).

## 2. Unstick the waiting
An issue **In progress** with a `drive/<n>` branch (`git branch --list 'drive/*'`) and no open PR: a session ran out mid-build. A Pair issue: switch to that branch and carry on from its last commit (step 5). An Agent issue: a `builder` had it, so carry on at step 4C.2, with a new `builder` told that the branch exists; its interrupted build doesn't count as a failure.

An issue that was **In progress** with no open PR, no build running for it, and no commits for a day: its build died. Look at the latest `pnpm pi:runs` summary under `~/.pi/agent/runs/` and treat it as a failed build (step 3).

## 3. A failed or held build
`pnpm pi:runs` makes one attempt, and retries it once by itself when the build is what failed (red checks, a crash, no commit). The last lines of its summary (`~/.pi/agent/runs/<n>-<time>/summary.txt`) say which case this is:
- **OUTAGE:** OpenRouter is out of credit or down. That isn't a failed build and uses up no attempt. Say so once in a `needs-operator` issue if there isn't one, and leave the issue Ready.
- **STOPPED, retry unused:** the brief or a test needs an answer. Read `<k>.out`. Answer a SPEC QUESTION with the `fix-spec` skill; fix a wrong brief or test in a `specs/…` PR. Then `pnpm pi:runs --clean <n>` and start the retry **with `--attempts 1`** (step 4). Comment on the issue: "Attempt 1 stopped: <cause>; <what you changed>."
- **FAILED or STOPPED with no attempt left:** escalate. Don't diagnose it yourself: label the issue `needs-review` and comment what failed in each attempt. `drive.sh` runs an Opus review on it next, which fixes the brief, switches the issue to Pair, or files it for the operator.
- **`agent:merge` held its PR, or its CI stayed red:** that attempt failed after all. If the issue has had only one attempt, close the PR, fix the cause, and start the retry with `--attempts 1`; otherwise escalate. A hold that's the checker's mistake, not the build's, is a harness problem: escalate that too.
- **After the review:** an issue whose latest comment is `Review: rebuild`: `pnpm pi:runs --clean <n>` and start a build (step 4, or 4C), again with one attempt and one retry.
- If that round fails too, on the same root cause, it's intractable: step 6.

## 4. Brief and build Agent issues with Pi (`agent=pi` only)
- **Builds run detached; never wait on one.** Start each issue's build on its own, so it outlives this session:
  `setsid nohup pnpm pi:runs <n> > ~/.pi/agent/runs/launch-<n>.log 2>&1 < /dev/null &`. Never have more issues building at once than the build limit: `pgrep -af '^node scripts/pi-runs.ts'` lists the running ones, one line each. Don't build two issues that touch the same files at once: the second would conflict at merge. A building issue is In progress: leave it alone. Its PR lands in step 1 of a later iteration; if it fails, its summary under `~/.pi/agent/runs/` sends it to step 3. While builds run, carry on: brief the next issues, or end the iteration.
- **First, start what's briefed:** Ready Agent issues labeled `agent-brief` with no open PR and no build running, up to the build limit.
- Take up to 5 issues that are Ready, Executor Agent, unblocked, without `agent-brief`. Brief them with the `harden-spec` skill, Light tier unless it says Full. **The operator's yes is not needed under D7.**
- **App issues** (`apps/`, `packages/db`): brief one only once the foundation it builds on is on `main` (#145 for the API and database, #150 for the web). Pi can't see a browser, so every visible behavior the issue asks for needs a test through the scaffold's own test setup (API routes through its test client, components through its component tests), and the brief names the existing file whose pattern to copy.
- If a brief needs a new dependency, add it in the same specs PR (`pnpm add`; check its license against ADR-008 and ADR-016; record borrowed code in `THIRD_PARTY.md`). Pi's guard won't let the builder add one.
- Land the specs: branch `specs/<n>-<m>`, `pnpm exec prettier --write specs/<n>` (an unformatted spec turns CI red, and the builder's move then shows as an edit: #156), commit with explicit paths, push, `gh pr create`, wait for CI (`gh pr checks <pr> --watch`), merge it, then append the briefs to the issues and label them `agent-brief`.
- Then start their builds, up to the build limit (unattended, one attempt and one retry, a PR per winner). The rest start in a later iteration. A Pi driver adds `--fresh-eyes` to each build (a second Pi session reviews it before the PR); that never counts as a strong-model review.

## 4C. Build Agent issues with subagents (`claude` only)
You orchestrate; the subagents build and review. Don't build an Agent issue in your own context, and don't read what a subagent can read for you.

1. **Pick units of work, up to the build limit,** that don't touch the same files, from the Ready, unblocked Agent issues, in step 0's order. A unit is one issue, or **up to three small ones** that change the same area and are easiest to build together: a small build costs about as much as a big one. Leave out an issue that's a decision, or that needs one: step 6. Set each issue In progress.
2. **Build:** one `builder` agent per unit (Agent tool, `subagent_type: builder`), all in one message so they run side by side. Give it the issue numbers, the branch (`drive/<n>`, the unit's first issue), and anything you know that the issue doesn't say. Not a plan: it reads the issue itself.
3. **Review:** when a build is committed, one `build-reviewer` agent with the issue numbers, the branch, and the worktree's path. Never pass on the builder's own account of its work: fresh eyes are the point.
4. **One retry.** The attempt failed if the builder ended without a passing commit, or the reviewer says `REVIEW: fix`. Send the findings, or the failure, to the **same** builder with SendMessage (it still has its context). If it committed nothing, its worktree was removed when it finished, and a resumed builder would work in this checkout: start a new `builder` with them instead, on the existing branch if there is one. If the builder stopped with a question, answer it from the issue and the docs, and that answer is the retry; a product decision goes to step 6 instead. Then have a new `build-reviewer` check the fixes.
5. **Still failing: escalate.** Push the branch without a PR, label the issue `needs-review`, and comment what failed in both attempts and where the branch is. Don't fix it yourself, and don't merge it "mostly done". In a unit of several issues, drop only the failing one if its commit comes out cleanly.
6. **Land it:** from this checkout, `git push -u origin drive/<n>`, `gh pr create` (what changed, the decisions made, the reviewer's "not blocking" list, `Closes #…` for each issue, the attribution line), wait for CI, merge when green (step 1's rules), and set the issues Done. Red CI on a build that has had its retry: escalate. If `main` moved under it, a clean `git rebase origin/main` in the worktree isn't a new attempt.
7. **Clean up** the worktree once its branch is merged or pushed: `git worktree remove --force <path>`.

**Wait for every subagent before you end.** The session ending ends them too, and their uncommitted work is lost.

## 5. Build one Pair issue yourself
- The top Ready, unblocked Pair issue. Set it In progress. Read the issue, the docs it cites, and the code it touches. **A Pi driver builds only code-shaped Pair issues** (code with tests); it leaves design, doc, decision, eval, research, fixture, and credentials/cloud Pair issues for Claude or the operator.
- **Before your first edit, `git switch -c drive/<n>`** (or `git switch drive/<n>` if it exists); never edit on `main`. Commit on the branch as soon as something works. A session can end at any moment (the usage limit ended #18's four minutes in, mid-edit, on `main`), and `drive.sh` stashes anything uncommitted before the next iteration, which starts from `main`: only commits on the branch carry over. Commit as often as you like: the merge squashes the PR to one commit, which counts once toward the next review.
- **Building a foundation (#145, #150):** in the same PR, extend `AGENTS.md` ("Commands", "Where things are", "Protected paths") and the Pi guard's golden-test rule (`.pi/extensions/guard/rules.ts`, `isTestFile` and `TEST_PATHS`, with its tests) to cover `apps/`, so existing app tests are golden and Pi's briefs have a map. The operator approved these harness edits (D8).
- Follow AGENTS.md: hard rules, domain rules, TypeScript style. Write tests for what you add. A Pair issue that's too big for one iteration: split it into issues (sub-issues of the same epic, with blocked-by links), build the first, and leave the rest Ready.
- `pnpm verify --all` passes, then push, `gh pr create` (body: what changed, decisions made, `Closes #<n>`, the attribution line), wait for CI, and merge when green. Set the issue Done.
- Decisions the issue leaves open: make them, and record each in the PR body and as an issue comment, marked *Proposed* in a doc if it belongs in one: a divergence from Tactus in technical-design ADR-001, an engine rule in `docs/domain-model.md`. #15, #145, and #192 left theirs only in the PR body. Only the list in step 6 goes to the operator.

## 6. What goes to the operator
Only:
- **Real decisions:** product direction or scope; spending money (a new paid service, a model or plan that costs more); accounts, credentials, DNS, billing; reversing something *Settled* in the docs; licensing a third-party asset.
- **Intractable problems:** the same failure three times, or a blocker outside the repo.
- **Operator-executor issues** (#146 GCP, #155 the Paprika export, …): don't do them; make sure they're Ready and visible.

For each: label the issue `needs-operator`, and comment with the question, the options, your recommendation, and what's blocked on it. Then move on to other work: never wait.

## Quality floor (the slop budget)
The operator accepts some tech debt for speed, not broken gates. Never weaken a check: no lint suppressions, no `.skip`, no editing a test's expectation to match your output, no `--no-verify`. Golden fixtures change only with a reason in the PR. Shortcuts you knowingly take go as one line each in #141 (post-M0 hardening). The harness (AGENTS.md, `.claude/`, `.pi/`, `scripts/` gates) changes only under the freeze rule (a failed build, or a stumble seen in 3 or more builds) and for the foundation edits in step 5.

## 7. End
Finish with a short report of what you did (issues, PRs, merges, anything filed for the operator), and then **one final line, exactly one of**:
- `DRIVE: CONTINUE`: there is more workable now.
- `DRIVE: IDLE`: everything left waits on the operator, on CI, or on a running build. `drive.sh` then waits up to 30 minutes, and starts the next iteration as soon as a running build finishes.

`scripts/drive.sh` reads that line to decide when to start the next iteration.

**In Pi** (`scripts/drive.sh --driver pi`), `.pi/prompts/drive.md` changes some of these steps, and wins over this file.

---
name: drive
description: 'One iteration of the autonomous M0 driver (roadmap D7): land green PRs, review when due, brief and build agent issues with Pi, build one Pair issue yourself, and file what needs the operator. Run by scripts/drive.sh in the devcontainer, one fresh session per iteration; the operator can also run /drive by hand.'
---

# Drive M0 forward, one iteration

You are the driver (roadmap D7, 2026-12-19): an autonomous strong-model session in the devcontainer. The operator wants M0 as fast as machines and credits allow, every epic in scope, and to be asked **only for a real decision or an intractable problem**. You run with permissions bypassed; `scripts/driver-guard.ts` refuses pushes to `main`, force-pushes, and operator-only `gh` calls. Everything lands through a PR whose CI is green. A fresh session runs each iteration, so nothing carries over except git, GitHub, and the files below.

Do **one unit of work** (the first step below that has work), then end (step 7). Don't start a second Pair task in one iteration: context is the limit.

## 0. Orient (a minute, no more)
- `git log --oneline -10`, `gh pr list --json number,title,headRefName,statusCheckRollup`, and `pwsh scripts/agent-queue.ps1` (the agent frontier) and `pwsh scripts/agent-queue.ps1 -Blocked`.
- Skip every issue labeled `needs-operator` or `external`.
- **Order:** M0 milestone issues first (P0, then P1, …), then Phase R issues that block M0 (P0), then the rest of Phase R by priority.
- The Project's Executor says who builds: **Agent** = Pi, after a brief; **Pair** = you; **Operator** = only the operator (accounts, money, the family, their private data). Status hygiene is yours: when an issue's blockers are all closed, move it from Backlog to Ready (`pwsh scripts/agent-queue.ps1 -Issue <n> -SetStatus Ready`).

## 1. Land what's done
- `pnpm agent:merge`: it merges green `pi/<n>` PRs that match their briefs and sets them Done. For each **HOLD**, go to step 3 for that issue.
- Your own open PRs (`drive/<n>`, `specs/…`): if CI is green, `gh pr merge <pr> --rebase --delete-branch`, then set the issue Done. If CI is red, fix it on the branch (this is the unit of work).
- If `agent:merge` says a batch review is due: run the `review-build` skill on the builds since the last review. That's the unit of work.

## 2. Unstick the waiting
An issue that was **In progress** with no open PR and no commits for a day: its build died. Look at the latest `pnpm pi:runs` summary under `~/.pi/agent/runs/` and treat it as a failed build (step 3).

## 3. A failed or held build
Run `review-build` for it. Then one of: fix the brief or the tests (`fix-spec`) and re-run `pnpm pi:runs <n>`; or, after two failed rounds, change its Executor to Pair and build it yourself (step 5). A third failure on the same root cause is intractable: step 6.

## 4. Brief and build Agent issues (Pi)
- Take up to 5 issues that are Ready, Executor Agent, unblocked, without `agent-brief`. Brief them with the `harden-spec` skill, Light tier unless it says Full. **The operator's yes is not needed under D7.**
- If a brief needs a new dependency, add it in the same specs PR (`pnpm add`; check its license against ADR-008 and ADR-016; record borrowed code in `THIRD_PARTY.md`). Pi's guard won't let the builder add one.
- Land the specs: branch `specs/<n>-<m>`, commit with explicit paths, push, `gh pr create`, wait for CI (`gh pr checks <pr> --watch`), merge it, then append the briefs to the issues and label them `agent-brief`.
- Then build them: `pnpm pi:runs <n> <m> …` (unattended, best of 3, opens a PR per winner). Its PRs land in step 1 of a later iteration.

## 5. Build one Pair issue yourself
- The top Ready, unblocked Pair issue. Set it In progress. Read the issue, the docs it cites, and the code it touches.
- Work on branch `drive/<n>`. Small commits are fine; the PR is squashed by rebase anyway.
- Follow AGENTS.md: hard rules, domain rules, TypeScript style. Write tests for what you add. A Pair issue that's too big for one iteration: split it into issues (sub-issues of the same epic, with blocked-by links), build the first, and leave the rest Ready.
- `pnpm verify --all` passes, then push, `gh pr create` (body: what changed, decisions made, `Closes #<n>`, the attribution line), wait for CI, and merge when green. Set the issue Done.
- Decisions the issue leaves open: make them, and record each in the PR body and as an issue comment, marked *Proposed* in a doc if it belongs in one. Only the list in step 6 goes to the operator.

## 6. What goes to the operator
Only:
- **Real decisions:** product direction or scope; spending money (a new paid service, a model or plan that costs more); accounts, credentials, DNS, billing; reversing something *Settled* in the docs; licensing a third-party asset.
- **Intractable problems:** the same failure three times, or a blocker outside the repo.
- **Operator-executor issues** (#146 GCP, #155 the Paprika export, …): don't do them; make sure they're Ready and visible.

For each: label the issue `needs-operator`, and comment with the question, the options, your recommendation, and what's blocked on it. Then move on to other work: never wait.

## Quality floor (the slop budget)
The operator accepts some tech debt for speed, not broken gates. Never weaken a check: no lint suppressions, no `.skip`, no editing a test's expectation to match your output, no `--no-verify`. Golden fixtures change only with a reason in the PR. Shortcuts you knowingly take go as one line each in #141 (post-M0 hardening). The harness (AGENTS.md, `.claude/`, `.pi/`, `scripts/` gates) changes only under the freeze rule: a failed build, or a stumble seen in 3 or more builds.

## 7. End
Finish with a short report of what you did (issues, PRs, merges, anything filed for the operator), and then **one final line, exactly one of**:
- `DRIVE: CONTINUE`: there is more workable now.
- `DRIVE: IDLE`: everything left waits on the operator, on CI, or on a running build.

`scripts/drive.sh` reads that line to decide when to start the next iteration.

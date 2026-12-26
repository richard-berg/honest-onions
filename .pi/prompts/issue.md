---
description: "Build one hardened issue with the operator. Usage: /issue <number>"
argument-hint: <issue number>
---

Follow AGENTS.md for every entry point. Before writing, verify that you own a private isolated worktree on a unique topic branch from GitHub. Never use the caller’s checkout or another agent’s tree. Use GitHub exclusively for handoffs and PR integration. Never deploy. A conflict holds only that PR. Leave its branch untouched and continue independent work.

Build GitHub issue #$1 with me. Follow AGENTS.md exactly. Work in these phases, and **stop where it says STOP**.

Only this explicitly invoked builder workflow uses the brief and branch procedure below. Do not invoke it inside a supervisor job.

Build only authorized code tasks. Never push to `main` or merge. Push only your assigned `pi/<n>-<id>` branch and open its PR.

- **Pi sessions** run in a Linux devcontainer (`.devcontainer/`), under bash. `pwsh` is there only for `scripts/agent-queue.ps1`. Use `node -e` for JSON; `python3` is unusable.
- `gh` is logged in, and reading GitHub is normal work: `gh issue view <n>` (the body), `gh issue view <n> --comments` (comments only, and empty output when there are none), `gh run …`.
- When the guard refuses a command, its message quotes the exact part it refused; nothing else in that command ran. Run the other parts on their own.

When the brief lists a doc in its **Docs** line and gives the text, add it, copying the brief's fenced text byte for byte: the guard lets exact brief text through to `docs/`, fixtures, reference data, skills, and existing tests, and asks the operator about anything else. You may also fix nearby lines in that section that your change makes wrong; name each one in self-review.

For an unattended build, stop and report any missing authorization. Follow the specific scope and limits of the invocation.

## 1. Check it's buildable
Run these three commands:
- `gh issue view $1`: the title, labels, and body (the brief is at the end of the body).
- `gh issue view $1 --comments`: the comments **only**. It prints nothing when there are none; that's normal.
- `pwsh scripts/agent-queue.ps1 -Briefed`.
- If #$1 isn't in that list (not Ready, not Executor = Agent, has open blockers, or no `agent-brief` label), say why and STOP. Don't build an issue without an Agent brief.
- The **Agent brief** at the end of the body is your spec. It wins over anything above it. Use the text above it only for details the brief points to.

## 2. Load context (read; don't skim)
1. `.agents/skills/honest-onions-domain/SKILL.md`, always.
2. Every skill and file listed under **Read** in the brief.
3. Every file under **Files → modify**, in full, unless the brief names the parts to read (it does for long files and fixtures). Then read exactly those parts.

## 3. Plan
Write down:
- each file you'll create or change, and for each, the exported names and signatures;
- the order you'll work in (schema → engine logic → CLI → tests → docs);
- for each acceptance criterion, the test that covers it (by file and test name);
- which canonical functions from `honest-onions-domain` you'll call, and where;
- anything in the brief that's unclear or contradicts the code.

For a light brief (`## Agent brief (light)`), the plan is a few lines: the functions you'll change in each file, the canonical functions you'll call, and anything unclear.

If the last list is empty, **carry on to step 4 without waiting**: the brief settled everything. If it isn't empty, don't guess: STOP and ask.

## 4. Build
1. Confirm your private worktree was created with `bash scripts/agent-worktree.sh pi/$1` before starting Pi. Verify that the current branch matches `pi/$1-<id>` and the initial HEAD matches the fetched GitHub main SHA. Otherwise STOP. Run `pwsh scripts/agent-queue.ps1 -Issue $1 -SetStatus 'In progress'`.
2. If the brief lists files in `specs/$1/`, `git mv` each into its target path first. They are the contract: make them pass, and never weaken, skip, or delete them.
3. Follow the brief's **Steps** in order. A light brief has none: make its acceptance tests pass with the smallest change in its **Files**, calling the functions it names. After each step (or, for a light brief, each change) that compiles, run `pnpm verify` exactly as written, with no pipe and no redirect. Until every export a moved spec imports exists, `verify` fails on that spec's typecheck and lint; if a step's check says "`pnpm verify` passes" before then, check that the only failures are in the moved spec, and say so in your report.
4. Before each edit to a protected path (AGENTS.md), say in one line which **Files** or **Docs** item of the brief it is. When the text you replace and the text you write are both copied exactly from the brief's fenced blocks, the guard lets the edit through; otherwise it asks me. So copy exact text from the brief byte for byte: don't reflow, retype, or reformat it.
5. STOP and explain what you tried if the same check fails 3 times in a row, or a fix would need anything under **Stop and ask** in the brief or AGENTS.md.
6. Also STOP before you change a file that isn't in the brief's **Files** list (only include nearby corrections authorized under the documentation rule above). Never edit an expected value to match what your code now prints.
7. **If a provided test fails and you think the test or the brief is wrong**, don't change the test and don't work around it. STOP with exactly this block, filled in. I paste it into `/fix-spec` in a Claude Code session:
   ````text
   SPEC QUESTION #$1
   Test: <target path> › <test name>
   Assertion: <the failing expect line, copied>
   Expected: <expected value, verbatim>
   Received: <received value, verbatim>
   My code: <the function that produced it, with path and the relevant lines>
   Brief says: <the Contracts, Steps, or Decisions line you followed, quoted>
   Why I think the test or brief is wrong: <one or two sentences>
   Step I stopped at: <n>
   ````
   The same goes for an existing test or `pnpm hon check` that fails when the fix isn't in a file the brief names: fill in the block with that test. The answer comes back as a message telling you what changed; follow it, then carry on from the step you stopped at.

## 5. Self-review
Run `pnpm verify` (it formats what you changed), then `pnpm verify --all`, `git status --short`, `git diff origin/main --stat`, and `git diff origin/main`, and check every item:
- Every acceptance criterion has a test, and `pnpm verify --all` passes.
- Every file under "GOLDEN FILES CHANGED" in `verify`'s output is named in the brief's **Files** list. List them.
- No rule is re-derived inline where `honest-onions-domain` lists a canonical function.
- No `Date`, `console`, `any`, new non-null `!` outside tests, `as` casts to silence errors, `eslint-disable`, `TODO`, or commented-out code.
- No float arithmetic on amounts; quantities stay `Rational` and canonical strings.
- No third-party recipe prose was added anywhere.
- Docs named in the brief's **Docs** list are updated with its text. List any nearby lines you also fixed so they match (only within the authorized scope).
- Every comment you wrote says what the code beside it does (#134's builder put the description of the waiting draws on the field that holds every rest taker).
- Nothing outside the brief's file list changed (explain any exception).

Then show me the summary, the exact paths you'll stage, and the commit message, and carry on to step 6 without waiting: the operator reviews and merges your PR.

## 6. Land
Stage **only the paths you changed, by name** (`git add <path> <path> …`). `git mv` already staged each moved spec, both paths: don't `git add` a moved spec's old path, which no longer exists, so git refuses the whole command. Never `git add -A`, `git add .`, or `git commit -a`: stage only the named files. Commit in the style of `git log -5`: a title ending in `(#$1)`, **a blank line** (without one, git reads the whole body as the title, and #176's PR couldn't open), a bulleted body, a "Spec adaptations:" paragraph if anything differed from the brief, `Closes #$1`, and the trailer `Co-authored-by: Pi <noreply@pi.dev>`. Replace <id> below with your actual 16-character hex suffix. Push your branch and open a PR. Never push `main`, and never merge: the operator merges green PRs in batches.
```bash
git push -u origin pi/$1-<id>
gh pr create --base main --head pi/$1-<id> --title "$(git log -1 --format=%s)" --body "<the self-review summary>

Closes #$1"
```
Watch CI for **your** commit; GitHub takes a few seconds to start the run:
```bash
sha=$(git rev-parse HEAD); id=""
for i in $(seq 60); do id=$(gh run list --commit "$sha" --json databaseId --jq '.[0].databaseId // empty'); [ -n "$id" ] && break; sleep 5; done
if [ -n "$id" ]; then timeout 10m gh run watch --exit-status "$id"; else echo "no CI run for $sha after 5 minutes"; fi
```
If CI goes red, fix forward on the branch (a new commit, then `git push`). When it's green, run `pwsh scripts/agent-queue.ps1 -Issue $1 -SetStatus 'In review'`, and report the commit, the PR, and the run id.

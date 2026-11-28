---
description: "Build one hardened issue with the operator, plan first. Usage: /issue <number>"
argument-hint: <issue number>
---
Build GitHub issue #$1 with me. Follow AGENTS.md exactly. Work in these phases, and **stop where it says STOP**.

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

## 3. Plan, then STOP
Reply with:
- each file you'll create or change, and for each, the exported names and signatures;
- the order you'll work in (schema → engine logic → CLI → tests → docs);
- for each acceptance criterion, the test that covers it (by file and test name);
- which canonical functions from `honest-onions-domain` you'll call, and where;
- anything in the brief that's unclear or contradicts the code. Don't guess: ask.

Then STOP and wait for my OK.

## 4. Build
1. `pwsh scripts/agent-queue.ps1 -Issue $1 -SetStatus 'In progress'`, then `git pull --rebase`. If the status change fails, mention it in your next report and carry on; don't debug `gh` credentials.
2. If the brief lists files in `specs/$1/`, `git mv` each into its target path first. They are the contract: make them pass, and never weaken, skip, or delete them.
3. Follow the brief's **Steps** in order. After each step that compiles, run `pnpm verify` exactly as written, with no pipe and no redirect.
4. STOP and explain what you tried if the same check fails 3 times in a row, or a fix would need anything under **Stop and ask** in the brief or AGENTS.md.
5. Also STOP before you change a file that isn't in the brief's **Files** list (docs lines that AGENTS.md lets you fix are the exception). If an existing test, `pnpm hon check`, or a provided test fails and the fix isn't in a file the brief names, the test may be right and the brief wrong. Show me the failing assertion and the code it depends on, and let me decide. Never edit an expected value to match what your code now prints.

## 5. Self-review, then STOP
Run `pnpm verify --all`, `git status --short`, `git diff origin/main --stat`, and `git diff origin/main`, and check every item:
- Every acceptance criterion has a test, and `pnpm verify --all` passes.
- Every file under "GOLDEN FILES CHANGED" in `verify`'s output is named in the brief's **Files** list. List them.
- No rule is re-derived inline where `honest-onions-domain` lists a canonical function.
- No `Date`, `console`, `any`, new non-null `!` outside tests, `as` casts to silence errors, `eslint-disable`, `TODO`, or commented-out code.
- No float arithmetic on amounts; quantities stay `Rational` and canonical strings.
- No third-party recipe prose was added anywhere.
- Docs named in the brief's **Docs** list are updated with its text. List any nearby lines you also fixed so they match (AGENTS.md allows this; it doesn't need a question).
- Nothing outside the brief's file list changed (explain any exception).

Then show me the summary, the exact paths you'll stage, and the draft commit message, and STOP for my OK to push. Only a reply that tells you to push or land (such as "push" or "OK to push") is that OK. Anything else, such as a question, a fix, or news that a tool works again, isn't: deal with it, then ask again.

## 6. Land
Stage **only the paths you changed, by name** (`git add <path> <path> …`). `git mv` already staged each moved spec, both paths: don't `git add` a moved spec's old path, which no longer exists, so git refuses the whole command. Never `git add -A`, `git add .`, or `git commit -a`: other sessions may be editing. Commit in the style of `git log -5`: a title ending in `(#$1)`, a bulleted body, a "Spec adaptations:" paragraph if anything differed from the brief, `Closes #$1`, and the trailer `Co-authored-by: Pi <noreply@pi.dev>`. Then `git pull --rebase`, `git push`, and watch CI with `gh run watch --exit-status $(gh run list --branch main --limit 1 --json databaseId --jq '.[0].databaseId')`. If CI goes red, fix forward before anything else.

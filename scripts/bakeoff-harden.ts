// The harden half of scripts/bakeoff.ts (`pnpm bakeoff --harden`): each side writes an Agent brief and its tests for
// the same issue, by .claude/skills/harden-spec, and one cheap builder builds both. A brief is judged by whether it
// passes a few mechanical checks, whether the builder then gets through it, and a blind review.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  builderEnv,
  type Entry,
  findingsFor,
  type IssueResult,
  isolate,
  Outage,
  readReview,
  rejection,
  type Results,
  type Side,
  sideX,
} from "./bakeoff.ts";
import {
  ATTEMPTS,
  attempt,
  attemptRow,
  build,
  outcomeOf,
  parseModel,
  promptFor,
  run,
  runSession,
  sh,
} from "./builder.ts";
import { briefOf } from "./review-check.ts";

const SIDES = ["A", "B"] as const;
const WHO = ["-c", "user.name=Bakeoff builder", "-c", "user.email=bakeoff@honestonions.org"];

/** The commit to brief `issue` from: the one before its `specs/<n>/` first appeared, or `base` if it never did. */
export function baseWithoutSpecs(issue: number, base: string, cwd?: string): string {
  const added = sh(
    "git",
    ["log", "--reverse", "--no-renames", "--diff-filter=A", "--format=%H", base, "--", `specs/${String(issue)}/`],
    cwd,
  ).split("\n")[0];
  return added ? sh("git", ["rev-parse", `${added}^`], cwd) : base;
}

/** The issue as it was before anyone briefed it: its body without the Agent brief and the rule above it. */
export function unbriefed(body: string): string {
  const text = body.replace(/\r\n/g, "\n");
  const at = text.search(/^## Agent brief\b/m);
  const spec = at < 0 ? text : text.slice(0, at);
  return `${spec
    .trimEnd()
    .replace(/\n---$/, "")
    .trimEnd()}\n`;
}

/** Where a provided test says it belongs (its `// Target:` first line), when that's a test folder. */
export function targetOf(content: string): string | undefined {
  const target = /^\/\/ Target: `?([^\s`]+)`?\s*$/.exec(content.split(/\r?\n/)[0] ?? "")?.[1];
  if (target === undefined || target.includes("..")) return undefined;
  return /^(packages|apps)\/[\w-]+\/test\/[\w./-]+\.test\.tsx?$/.test(target) ? target : undefined;
}

export interface Briefing {
  issue: number;
  brief: string | undefined;
  /** The files under specs/<issue>/. */
  specs: readonly { path: string; content: string }[];
  /** Every file the hardener changed or added. */
  touched: readonly string[];
  /** Whether a path was already there before it started. */
  existed: (path: string) => boolean;
}

/** What makes a briefing unusable before anything is built, or [] when a builder can be given it. */
export function briefingProblems(b: Briefing): string[] {
  const problems: string[] = [];
  const specs = `specs/${String(b.issue)}/`;
  if (b.brief === undefined || briefOf(b.brief) === undefined)
    problems.push("brief.md is missing, or has no `## Agent brief` heading");
  const tests = b.specs.filter((s) => /\.test\.tsx?$/.test(s.path));
  if (tests.length === 0) problems.push(`there is no test file in ${specs}`);
  for (const t of tests) {
    const target = targetOf(t.content);
    if (target === undefined) problems.push(`${t.path}: its first line doesn't name a \`// Target:\` in a test folder`);
    else if (b.existed(target)) problems.push(`${t.path}: its target ${target} already exists`);
  }
  const stray = b.touched.filter((path) => path !== "brief.md" && !path.startsWith(specs));
  if (stray.length > 0) problems.push(`it changed more than the brief and ${specs}: ${stray.join(", ")}`);
  return problems;
}

/** The type errors a test can't get from a missing export: vitest passes them, and `pnpm verify` stops the builder. */
export function typeErrors(log: string): string[] {
  return log.split(/\r?\n/).filter((line) => {
    const code = /\berror (TS\d+)\b/.exec(line)?.[1];
    return code !== undefined && code !== "TS2305" && code !== "TS2307";
  });
}

/** What the hardener is told. */
export function hardenPrompt(issue: number, issueFile: string, skillFile: string): string {
  return `Write the Agent brief and the acceptance tests for GitHub issue #${String(issue)}, **unattended**. You're in a repository of your own, at the commit to brief against. Nobody is watching, and nobody can answer a question.

The issue is in \`${issueFile}\`: read it there. Then read \`${skillFile}\` and follow it, with these changes, which win over it:

1. You have no GitHub and no operator. Skip step 1 (the gate) and step 7 (landing). Where the skill says to ask the operator, decide yourself and note the decision in the brief.
2. You have no subagents: gather the facts yourself. "origin/main" is HEAD.
3. Write the tests to \`specs/${String(issue)}/\`, and the brief, from its \`## Agent brief\` heading on, to \`brief.md\` at the repository root. Change nothing else and don't commit: you may try the tests at their targets, but restore the repository afterwards. Don't implement the issue.

End your final message with one line: \`RESULT: briefed\`, or \`RESULT: stopped: <why>\`.
`;
}

/** What the blind reviewer is told. */
export function hardenReviewPrompt(issue: number, issueFile: string): string {
  return `Two engineers each wrote a brief and acceptance tests for the same issue (#${String(issue)}), from the same starting commit. The same cheap builder then worked from each. Compare the briefs. You aren't told who wrote them; don't guess, and don't let style or length decide.

- The issue, as both got it: \`${issueFile}\`.
- Their work: the folders \`X\` and \`Y\` here, each a full checkout with dependencies installed. \`brief.md\` is the brief. The tests are in \`specs/${String(issue)}/\`, or where the build moved them. If \`git log -2\` shows a "Build of" commit, that is the builder's change; if not, the builder failed with that brief.

A good brief and its tests pin down the behavior the issue asks for: a build that passes them is right, and a right build passes them. Find where they don't: behavior the issue asks for that no test holds the builder to (show a wrong implementation that passes, or a case a build gets wrong), tests that demand what the issue doesn't ask or contradicts, statements in the brief that are false about the code, and design decisions that are wrong. Prove each by running code or by quoting the code. **Check every finding against both X and Y.** Don't report style, naming, or anything the issue rules out.

- high: a build would be wrong in ordinary use, or a correct build can't pass.
- medium: wrong or unpinned in an edge case a user could meet.
- low: a real defect with little effect.

The better brief has fewer and less serious problems; when that's equal, the one you'd rather hand a builder. Say "tie" when you have no real preference.

End your final message with exactly one block like this (an empty list for no problems):

\`\`\`json
{"better": "X", "why": "one or two sentences", "X": [], "Y": [{"severity": "medium", "what": "what goes wrong, and the case that shows it"}]}
\`\`\`
`;
}

interface Hardened {
  ok: boolean;
  /** specs/<n>/ files and the brief, copied out of the hardener's repository. */
  saved: string;
  attempts: string[];
  flags: string[];
  costUSD: number;
  minutes: number;
}

const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) =>
          join(e.parentPath, e.name)
            .slice(dir.length + 1)
            .replaceAll("\\", "/"),
        )
    : [];

function copyInto(from: string, to: string, path: string): void {
  mkdirSync(dirname(join(to, path)), { recursive: true });
  copyFileSync(join(from, path), join(to, path));
}

/** Puts each test at its target in a fresh repository, and runs them there: at least one must fail before any build. */
async function proveTests(issue: number, saved: string, base: string, at: string, logs: string) {
  isolate(at, base, `prove/${String(issue)}`);
  const targets: string[] = [];
  for (const path of filesIn(join(saved, "specs", String(issue)))) {
    const from = join(saved, "specs", String(issue), path);
    const target = targetOf(readFileSync(from, "utf8"));
    if (target === undefined) continue;
    mkdirSync(dirname(join(at, target)), { recursive: true });
    copyFileSync(from, join(at, target));
    targets.push(target);
  }
  const vitest = await run("pnpm", ["exec", "vitest", "run", ...targets], {
    cwd: at,
    log: join(logs, "vitest.log"),
    timeoutMin: 10,
  });
  await run("pnpm", ["typecheck"], { cwd: at, log: join(logs, "typecheck.log"), timeoutMin: 10 });
  return {
    problems: vitest.code === 0 ? ["every test already passes before anything is built, so they pin nothing down"] : [],
    flags: typeErrors(readFileSync(join(logs, "typecheck.log"), "utf8")).map((e) => `type error in a test: ${e}`),
  };
}

async function harden(r: Results, side: Side, index: number, sideDir: string, work: string): Promise<Hardened> {
  const plan = r.issues[index];
  if (plan === undefined) throw new Error(`no issue at ${String(index)}`);
  const { issue, base } = plan;
  const issueFile = resolve(sideDir, "..", "issue.md");
  const skillFile = resolve(sideDir, "..", "harden-spec.md");
  const model = parseModel(r.models[side]);
  const out: Hardened = { ok: false, saved: join(sideDir, "briefed"), attempts: [], flags: [], costUSD: 0, minutes: 0 };
  let note = "";
  for (let k = 1; k <= ATTEMPTS && !out.ok; k++) {
    const logs = join(sideDir, `harden-${String(k)}`);
    const at = join(work, `${side}-harden${String(k)}`);
    mkdirSync(logs, { recursive: true });
    isolate(at, base, `specs/${String(issue)}`);
    const session = await runSession(model, hardenPrompt(issue, issueFile, skillFile) + note, {
      cwd: at,
      sessionDir: join(logs, "session"),
      log: join(logs, "log"),
      env: builderEnv(issueFile),
      timeoutMin: r.timeoutMin,
    });
    if (session.outage) throw new Outage(`${r.models[side]}: ${session.text.trim().slice(-300)}`);
    out.costUSD += session.costUSD;
    out.minutes += session.minutes;

    const lines = (args: string[]) => sh("git", args, at).split("\n").filter(Boolean);
    const touched = [
      ...new Set([
        ...lines(["diff", "--no-renames", "--name-only", base]),
        ...lines(["ls-files", "--others", "--exclude-standard"]),
      ]),
    ];
    rmSync(out.saved, { recursive: true, force: true });
    mkdirSync(out.saved, { recursive: true });
    const specsDir = `specs/${String(issue)}`;
    const specs = filesIn(join(at, specsDir)).map((f) => `${specsDir}/${f}`);
    for (const path of specs) copyInto(at, out.saved, path);
    const briefFile = join(at, "brief.md");
    if (existsSync(briefFile)) copyInto(at, out.saved, "brief.md");
    const problems = briefingProblems({
      issue,
      brief: existsSync(briefFile) ? readFileSync(briefFile, "utf8") : undefined,
      specs: specs.map((path) => ({ path, content: readFileSync(join(at, path), "utf8") })),
      touched,
      existed: (path) => sh("git", ["ls-tree", "--name-only", base, "--", path], at) !== "",
    });
    if (session.timedOut) problems.push("it ran out of time");
    out.flags = [];
    if (problems.length === 0) {
      const proof = await proveTests(issue, out.saved, base, join(work, `${side}-prove${String(k)}`), logs);
      problems.push(...proof.problems);
      out.flags = proof.flags;
    }
    out.ok = problems.length === 0;
    out.attempts.push(
      `  brief ${String(k)}  ${out.ok ? "usable" : `REJECTED (${problems.join("; ")})`}  $${session.costUSD.toFixed(3)}  ${session.minutes.toFixed(0)} min`,
    );
    note = `\n## This is the retry\nAn earlier attempt failed, and this one is the last. You start again from the same commit, without its work. It was rejected: ${problems.join("; ")}.\n`;
  }
  return out;
}

/** A repository at `at` with the side's tests committed on `base`, as a specs PR would land them; returns that commit. */
function withSpecs(at: string, base: string, issue: number, saved: string): string {
  isolate(at, base, `build/${String(issue)}`);
  for (const path of filesIn(saved)) if (path !== "brief.md") copyInto(saved, at, path);
  sh("git", ["add", "--", `specs/${String(issue)}`], at);
  sh("git", [...WHO, "commit", "-q", "--no-verify", "-m", `Acceptance tests for #${String(issue)} (agent brief)`], at);
  sh("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], at);
  return sh("git", ["rev-parse", "HEAD"], at);
}

/** One issue of a harden bakeoff: both sides brief it, the same builder builds both, and the reviewer compares. */
export async function runHardenIssue(r: Results, index: number, dir: string, keep: boolean): Promise<IssueResult> {
  const plan = r.issues[index];
  const builder = r.builder;
  if (plan === undefined || builder === undefined) throw new Error(`no harden issue at ${String(index)}`);
  const { issue } = plan;
  const runDir = resolve(dir, String(issue));
  const work = join(homedir(), "runs", `bakeoff-${basename(dir)}-${String(issue)}`);
  // What an interrupted run left of this issue; it starts over.
  rmSync(runDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const spec = unbriefed(sh("gh", ["issue", "view", String(issue), "--json", "body", "--jq", ".body"]));
  const issueFile = join(runDir, "issue.md");
  writeFileSync(issueFile, spec);
  copyFileSync(".claude/skills/harden-spec/SKILL.md", join(runDir, "harden-spec.md"));
  const template = readFileSync(".pi/prompts/build.md", "utf8");

  const runSide = async (side: Side) => {
    const sideDir = join(runDir, side);
    mkdirSync(sideDir, { recursive: true });
    const briefed = await harden(r, side, index, sideDir, work);
    const entry: Entry = {
      passed: false,
      first: false,
      attempts: briefed.attempts,
      costUSD: 0,
      minutes: 0,
      changed: 0,
      flags: briefed.flags,
      hardened: { ok: briefed.ok, costUSD: briefed.costUSD, minutes: briefed.minutes },
    };
    if (!briefed.ok) return { entry, briefed, winDir: undefined };

    const brief = briefOf(readFileSync(join(briefed.saved, "brief.md"), "utf8")) ?? "";
    const briefFile = join(sideDir, "body.md");
    writeFileSync(briefFile, `${spec}\n---\n\n${brief}`);
    const branch = `build/${String(issue)}`;
    const tried = await build(
      (k, note) => {
        const at = join(work, `${side}${String(k)}`);
        const base = withSpecs(at, plan.base, issue, briefed.saved);
        return attempt(parseModel(builder), {
          k,
          branch,
          dir: at,
          sessionDir: join(sideDir, `session-${String(k)}`),
          base,
          runDir: sideDir,
          prompt: promptFor(template, issue, briefFile, branch) + note,
          env: builderEnv(briefFile),
          timeoutMin: r.timeoutMin,
          check: () => rejection(findingsFor(issue, brief, at, base)),
        });
      },
      { attempts: ATTEMPTS, retryStops: true, runDir: sideDir },
    );
    if (tried.some((t) => outcomeOf(t) === "outage"))
      throw new Outage(`${builder}: ${tried.at(-1)?.text.trim().slice(-300) ?? ""}`);
    const win = tried.find((t) => outcomeOf(t) === "won");
    if (win)
      writeFileSync(
        join(runDir, `${side}.patch`),
        `${sh("git", ["diff", "--binary", "HEAD~1", "HEAD"], win.dir)}\n`,
      );
    entry.passed = win !== undefined;
    entry.first = win?.k === 1;
    entry.attempts = [...briefed.attempts, ...tried.map(attemptRow)];
    entry.costUSD = tried.reduce((s, t) => s + t.costUSD, 0);
    entry.minutes = tried.reduce((s, t) => s + t.minutes, 0);
    entry.changed = win?.changed ?? 0;
    return { entry, briefed, winDir: win?.dir };
  };
  const [a, b] = await Promise.all(SIDES.map(runSide));
  if (a === undefined || b === undefined) throw new Error("a side didn't run");
  const result: IssueResult = { ...plan, A: a.entry, B: b.entry };

  if (a.briefed.ok && b.briefed.ok) {
    const x = sideX(index);
    const room = join(work, "review");
    mkdirSync(room);
    copyFileSync(issueFile, join(room, "issue.md"));
    for (const [label, side] of [["X", x] as const, ["Y", x === "A" ? "B" : "A"] as const]) {
      const at = join(room, label);
      const { briefed, winDir } = side === "A" ? a : b;
      if (winDir === undefined) withSpecs(at, plan.base, issue, briefed.saved);
      else {
        renameSync(winDir, at);
        // A plain message: the builder's own could give a model away.
        const message = `Build of #${String(issue)}`;
        sh("git", [...WHO, "commit", "-q", "--amend", "--no-verify", "--reset-author", "-m", message], at);
      }
      copyFileSync(join(briefed.saved, "brief.md"), join(at, "brief.md"));
    }
    for (let k = 1; k <= 2 && result.review === undefined; k++) {
      const session = await runSession(parseModel(r.reviewer), hardenReviewPrompt(issue, "issue.md"), {
        cwd: room,
        sessionDir: join(runDir, `review-session-${String(k)}`),
        log: join(runDir, `review-${String(k)}.log`),
        env: builderEnv(issueFile),
        timeoutMin: r.timeoutMin,
      });
      if (session.outage) throw new Outage(`${r.reviewer}: ${session.text.trim().slice(-300)}`);
      result.review = readReview(session.text, x);
    }
  }
  if (!keep) rmSync(work, { recursive: true, force: true });
  return result;
}

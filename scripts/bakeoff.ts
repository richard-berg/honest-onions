// A bakeoff between two models, on either harness (roadmap D10). Run it INSIDE the devcontainer, from the clone's root:
//   pnpm bakeoff <model A> <model B> [--count 8 | --issues 1,2,…] [--reviewer claude:opus] [--timeout-min 45]
//                [--keep] [--dry-run]
//   pnpm bakeoff --resume <results dir>      # carry on after a usage limit, a crash, or Ctrl+C
// A model is claude:<model> (Claude Code) or pi:<provider/model> (Pi; `pi --list-models`), in any pairing:
//   pnpm bakeoff claude:sonnet pi:openrouter/deepseek/deepseek-v4.1-flash-1214
//   pnpm bakeoff claude:sonnet claude:opus
//   pnpm bakeoff pi:openrouter/deepseek/deepseek-v4.1-flash-1214 pi:openrouter/z-ai/glm-5.3
// Both models build the SAME issues, so the issues' difficulty cancels out: by default 8 briefed issues that
// landed lately, half of them built by Pi and half by the driver (as far as there are), each replayed from the commit before it landed. An open briefed issue starts from origin/main. Each side
// gets the same prompt and brief, one attempt and one retry (scripts/builder.ts), then fails that issue. When both
// sides pass, a third model reviews the two builds without being told which model wrote which.
// Each build runs in a repository of its own that holds only the history before the issue landed, with no remote and
// no GitHub login, so the real solution isn't at hand. Nothing is pushed, and no issue changes.
// Results: ~/.claude/bakeoffs/<time>/ (report.md, results.json, and each issue's logs and patches).
//
// A harden bakeoff compares two models at writing the Agent brief instead (scripts/bakeoff-harden.ts):
//   pnpm bakeoff --harden <model A> <model B> [--builder pi:<provider/model>] [the options above]
// Each model gets the same issue without its brief and writes the brief and the tests in specs/<n>/. One cheap
// builder (--builder, default PI_BUILD_MODEL, else PI_MODEL, else deepseek-flash-latest) then builds each brief,
// and the reviewer compares the two briefs and builds blind.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { builderOf } from "./agent-merge.ts";
import { baseWithoutSpecs, runHardenIssue } from "./bakeoff-harden.ts";
import {
  ATTEMPTS,
  type Attempt,
  attempt,
  attemptRow,
  build,
  outcomeOf,
  parseModel,
  ping,
  promptFor,
  runSession,
  sh,
  stopTogether,
} from "./builder.ts";
import { modelFor } from "./identity.ts";
import { briefOf, type Change, review } from "./review-check.ts";

export type Side = "A" | "B";
const SIDES = ["A", "B"] as const;

export interface Bug {
  severity: "high" | "medium" | "low";
  what: string;
}

/** The blind reviewer's answer, with its labels already turned back into sides. */
export interface Review {
  better: Side | "tie";
  why: string;
  bugs: Record<Side, Bug[]>;
}

/** One side's build of one issue. */
export interface Entry {
  passed: boolean;
  /** Passed on the first attempt. */
  first: boolean;
  attempts: string[];
  costUSD: number;
  minutes: number;
  changed: number;
  /** Files it changed that the brief doesn't name, and other flags from review-check: for reading, not scoring. */
  flags: string[];
  /** A harden bakeoff's briefing: the fields above are then about the cheap builder's build of that brief. */
  hardened?: { ok: boolean; costUSD: number; minutes: number };
}

export interface IssueResult {
  issue: number;
  base: string;
  /** Who built it when it really landed, or "open". */
  landedBy: string;
  A: Entry;
  B: Entry;
  /** Undefined when fewer than two builds passed, or the reviewer gave no usable answer. */
  review?: Review | undefined;
}

export interface Results {
  models: Record<Side, string>;
  reviewer: string;
  /** Set in a harden bakeoff: the model that builds both sides' briefs. */
  builder?: string | undefined;
  timeoutMin: number;
  issues: { issue: number; base: string; landedBy: string }[];
  done: IssueResult[];
}

export interface Landing {
  issue: number;
  sha: string;
  email: string;
}

const LANDING_FORMAT = "@%H %ae %(trailers:key=Co-authored-by,valueonly,separator=%x2C)";

/**
 * The briefed issues that landed, newest first, from `git log --no-renames --diff-filter=D --format=<LANDING_FORMAT>
 * --name-only -- specs/`: an issue lands in the commit that moves its provided tests out of `specs/<n>/`. `email` is
 * the builder's, also when the commit was squashed (builderOf).
 */
export function landings(log: string): Landing[] {
  const found = new Map<number, Landing>();
  let sha = "";
  let email = "";
  for (const line of log.split("\n")) {
    const head = /^@([0-9a-f]+) (\S+)(?: (.*))?$/.exec(line);
    if (head) {
      const [, hash = "", author = "", coauthors = ""] = head;
      const trailers = coauthors.split(",").map((c) => `Co-authored-by: ${c}`);
      sha = hash;
      email = builderOf(author, trailers.join("\n")) ?? author;
    }
    const issue = Number(/^specs\/([1-9]\d*)\//.exec(line)?.[1]);
    if (Number.isInteger(issue) && !found.has(issue)) found.set(issue, { issue, sha, email });
  }
  return [...found.values()];
}

/**
 * The newest `count` issues, half from each builder while both have enough: issues that one model is already known
 * to have built would favor it.
 */
export function mixed<T extends { landedBy: string }>(newest: readonly T[], count: number): T[] {
  const picked = new Set<T>();
  for (const who of new Set(newest.map((i) => i.landedBy)))
    newest
      .filter((i) => i.landedBy === who)
      .slice(0, Math.floor(count / 2))
      .forEach((i) => picked.size < count && picked.add(i));
  for (const i of newest) if (picked.size < count) picked.add(i);
  return newest.filter((i) => picked.has(i));
}

/** Which side the reviewer sees as X. It alternates, so neither side is always first. */
export function sideX(index: number): Side {
  return index % 2 === 0 ? "A" : "B";
}

/** Reads the reviewer's last fenced JSON block, and turns X and Y back into sides; undefined when it isn't usable. */
export function readReview(text: string, x: Side): Review | undefined {
  const json = [...text.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)].at(-1)?.[1];
  if (json === undefined) return undefined;
  const y: Side = x === "A" ? "B" : "A";
  try {
    const r = JSON.parse(json) as { better?: unknown; why?: unknown; X?: unknown; Y?: unknown };
    const bugs = (list: unknown): Bug[] => {
      if (!Array.isArray(list)) throw new Error("no bug list");
      return (list as { severity?: unknown; what?: unknown }[]).map(({ severity, what }) => {
        if ((severity !== "high" && severity !== "medium" && severity !== "low") || typeof what !== "string")
          throw new Error("not a bug");
        return { severity, what };
      });
    };
    if (r.better !== "X" && r.better !== "Y" && r.better !== "tie") return undefined;
    const [bugsX, bugsY] = [bugs(r.X), bugs(r.Y)];
    return {
      better: r.better === "tie" ? "tie" : r.better === "X" ? x : y,
      why: typeof r.why === "string" ? r.why : "",
      bugs: x === "A" ? { A: bugsX, B: bugsY } : { A: bugsY, B: bugsX },
    };
  } catch {
    return undefined;
  }
}

/** Who won an issue: the only side that passed, else the reviewer's choice. Undefined when two passes weren't reviewed. */
export function winner(r: IssueResult): Side | "tie" | undefined {
  if (r.A.passed !== r.B.passed) return r.A.passed ? "A" : "B";
  // Two failures are reviewed only in a harden bakeoff, where there are still two briefs to compare.
  return r.review?.better ?? (r.A.passed ? undefined : "tie");
}

/** The chance of a split at least this lopsided between two equal models (two-sided sign test; ties left out). */
export function signTest(a: number, b: number): number {
  const n = a + b;
  let tail = 0;
  let choose = 1;
  for (let k = 0; k <= Math.min(a, b); k++) {
    tail += choose;
    choose = (choose * (n - k)) / (k + 1);
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

/** Why a commit that passes still fails: it edited or dropped a provided test, or a golden file the brief doesn't name. */
export function rejection(findings: readonly { ok: boolean; what: string }[]): string {
  return findings
    .filter((f) => !f.ok && (/^specs\//.test(f.what) || /^golden .*NOT named/.test(f.what)))
    .map((f) => f.what)
    .join("; ");
}

/** The report: the score, the money, then each issue. */
export function report(r: Results): string {
  const sum = (side: Side, f: (e: Entry) => number) => r.done.reduce((total, i) => total + f(i[side]), 0);
  const n = r.done.length;
  const won = (side: Side) => r.done.filter((i) => winner(i) === side).length;
  const [a, b] = [won("A"), won("B")];
  const unreviewed = r.done.filter((i) => winner(i) === undefined).length;
  const bugs = (side: Side, severity: Bug["severity"]) =>
    r.done.reduce((t, i) => t + (i.review?.bugs[side].filter((x) => x.severity === severity).length ?? 0), 0);
  const row = (label: string, f: (side: Side) => string) => `| ${label} | ${f("A")} | ${f("B")} |`;
  const claude = SIDES.filter((s) => parseModel(r.models[s]).harness === "claude");
  const builderClaude = r.builder !== undefined && parseModel(r.builder).harness === "claude";
  const listPrice = (yes: boolean) => (yes ? " (list price)" : "");
  const briefing = (s: Side, f: (h: NonNullable<Entry["hardened"]>) => number) =>
    sum(s, (e) => (e.hardened ? f(e.hardened) : 0));
  const p = signTest(a, b);
  const lines = [
    `# ${r.builder === undefined ? "Bakeoff" : "Harden bakeoff"}: ${r.models.A} against ${r.models.B}`,
    "",
    `${String(n)} of ${String(r.issues.length)} issues done, one attempt and one retry each. Reviewer: ${r.reviewer}, without model names.`,
    ...(r.builder === undefined ? [] : [`Each side wrote the briefs; ${r.builder} built them.`]),
    "",
    `| | A: ${r.models.A} | B: ${r.models.B} |`,
    "|---|---|---|",
    row("Issues won", (s) => String(won(s))),
    ...(r.builder === undefined
      ? []
      : [
          row("Briefs that passed the checks", (s) => `${String(briefing(s, (h) => Number(h.ok)))} of ${String(n)}`),
          row("Briefing cost", (s) => `$${briefing(s, (h) => h.costUSD).toFixed(2)}${listPrice(claude.includes(s))}`),
          row("Briefing time", (s) => `${briefing(s, (h) => h.minutes).toFixed(0)} min`),
        ]),
    row("Passed", (s) => `${String(sum(s, (e) => Number(e.passed)))} of ${String(n)}`),
    row("Passed on the first attempt", (s) => `${String(sum(s, (e) => Number(e.first)))} of ${String(n)}`),
    row("Bugs found in review (high / medium / low)", (s) =>
      (["high", "medium", "low"] as const).map((v) => String(bugs(s, v))).join(" / "),
    ),
    row(
      "Cost, failed attempts included",
      (s) =>
        `$${sum(s, (e) => e.costUSD).toFixed(2)}${listPrice(r.builder === undefined ? claude.includes(s) : builderClaude)}`,
    ),
    row("Building time", (s) => `${sum(s, (e) => e.minutes).toFixed(0)} min`),
    "",
    `Ties: ${String(n - a - b - unreviewed)}.${unreviewed ? ` No usable review: ${String(unreviewed)}.` : ""}`,
    p > 0.05
      ? `**Not a clear result:** two equal models would split ${String(a)}–${String(b)} or further apart ${(p * 100).toFixed(0)}% of the time.`
      : `Two equal models would split ${String(a)}–${String(b)} or further apart only ${(p * 100).toFixed(1)}% of the time.`,
    ...(claude.length > 0 || builderClaude
      ? ["Claude's cost is the API list price. On a subscription it's paid in plan usage instead, not dollars."]
      : []),
    ...((claude.length === 1 && r.reviewer.startsWith("claude:")) || SIDES.some((x) => r.models[x] === r.reviewer)
      ? [
          "The reviewer is the same model as one side, or from the same family: it may favor that side. `--reviewer` changes it.",
        ]
      : []),
    "",
  ];
  const first = new Map<string, number>();
  for (const i of r.issues) first.set(i.landedBy, (first.get(i.landedBy) ?? 0) + 1);
  if (r.builder === undefined)
    lines.push(
      `First built by: ${[...first].map(([who, count]) => `${who} ${String(count)}`).join(", ")}. An issue Pi landed is one Pi is known to manage.`,
      "",
    );
  for (const i of r.done) {
    const w = winner(i);
    lines.push(`## #${String(i.issue)}: ${w === undefined ? "not reviewed" : w === "tie" ? "tie" : `${w} won`}`);
    for (const s of SIDES) {
      lines.push(
        "",
        `${s}: ${i[s].passed ? "passed" : "**failed**"}, ±${String(i[s].changed)}`,
        "```text",
        ...i[s].attempts,
        "```",
      );
      for (const f of i[s].flags) lines.push(`- Flag: ${f.split("\n")[0] ?? ""}`);
      for (const bug of i.review?.bugs[s] ?? []) lines.push(`- ${bug.severity}: ${bug.what}`);
    }
    if (i.review) lines.push("", `Reviewer: ${i.review.why}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** What the blind reviewer is told. */
export function reviewPrompt(issue: number, briefFile: string): string {
  return `Two engineers built the same issue (#${String(issue)}) from the same brief and the same starting commit. Compare their work. You aren't told who they are; don't guess, and don't let style decide.

- The brief: \`${briefFile}\` (from \`## Agent brief\` on).
- Their work: the folders \`X\` and \`Y\` here, each a full checkout with dependencies installed. \`git show HEAD\` in each is its whole change.

Both pass the provided tests and \`pnpm verify --all\`, so don't run those again. Find what the tests miss: attack each build with cases the brief implies but doesn't test. Prove a bug before you report it, by running code (a throwaway test, or \`pnpm hon\`), and **run every proof against both X and Y**, since a bug in one is often in the other. Don't report style, naming, or anything the brief rules out or doesn't ask for.

- high: a wrong result, lost data, or a security hole in ordinary use.
- medium: wrong in an edge case a user could meet.
- low: a real defect with little effect, or a gap in the tests it added.

The better build has fewer and less serious bugs; when that's equal, the one you'd rather maintain. Say "tie" when you have no real preference.

End your final message with exactly one block like this (an empty list for no bugs):

\`\`\`json
{"better": "X", "why": "one or two sentences", "X": [], "Y": [{"severity": "medium", "what": "what goes wrong, and the input that shows it"}]}
\`\`\`
`;
}

/** A repository at `dir` that holds only `base` and its history, as origin/main, with a branch to build on. */
export function isolate(dir: string, base: string, branch: string): void {
  mkdirSync(dir, { recursive: true });
  sh("git", ["init", "-q"], dir);
  // Pushing from here copies only what `base` can reach, so the landed solution isn't in there to be found.
  sh("git", ["push", "-q", dir, `${base}:refs/remotes/origin/main`]);
  sh("git", ["switch", "-q", "-c", branch, base], dir);
  sh("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--silent"], dir);
}

export function findingsFor(issue: number, brief: string, dir: string, base: string): { ok: boolean; what: string }[] {
  const changes = sh("git", ["diff", "-M", "--name-status", base, "HEAD"], dir)
    .split("\n")
    .filter(Boolean)
    .map((line): Change => {
      const [status = "", a = "", b] = line.split("\t");
      return b === undefined ? { status, path: a } : { status, path: b, from: a };
    });
  return review({
    issue,
    brief,
    message: sh("git", ["log", "-1", "--format=%B"], dir),
    changes,
    contentAt: (path) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : undefined),
    specsBefore: sh("git", ["ls-tree", "-r", "--name-only", base, `specs/${String(issue)}/`], dir)
      .split("\n")
      .filter(Boolean),
  });
}

/** A builder's environment: no GitHub login, no driver identity, and the same author for both sides. */
export function builderEnv(briefFile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HO_DRIVER: "1", // turns scripts/driver-guard.ts on for the Claude side
    HON_BRIEF_FILE: briefFile,
    GH_TOKEN: "none-in-a-bakeoff",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Bakeoff builder",
    GIT_AUTHOR_EMAIL: "bakeoff@honestonions.org",
    GIT_COMMITTER_NAME: "Bakeoff builder",
    GIT_COMMITTER_EMAIL: "bakeoff@honestonions.org",
  };
  // Set when this was started from inside a Claude Code session; the builder's own session must not inherit it.
  delete env["CLAUDECODE"];
  return env;
}

export class Outage extends Error {}

async function runIssue(r: Results, index: number, dir: string, keep: boolean): Promise<IssueResult> {
  const plan = r.issues[index];
  if (plan === undefined) throw new Error(`no issue at ${String(index)}`);
  const { issue, base } = plan;
  const runDir = join(dir, String(issue));
  const work = join(homedir(), "runs", `bakeoff-${basename(dir)}-${String(issue)}`);
  // What an interrupted run left of this issue; it starts over.
  rmSync(runDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const body = sh("gh", ["issue", "view", String(issue), "--json", "body", "--jq", ".body"]);
  const brief = briefOf(body);
  if (brief === undefined) throw new Error(`#${String(issue)} has no Agent brief`);
  const briefFile = join(runDir, "brief.md");
  writeFileSync(briefFile, body);
  const template = readFileSync(".pi/prompts/build.md", "utf8");

  const buildSide = async (side: Side): Promise<Attempt[]> => {
    const sideDir = join(runDir, side);
    mkdirSync(sideDir, { recursive: true });
    const branch = `build/${String(issue)}`;
    return build(
      (k, note) => {
        const at = join(work, `${side}${String(k)}`);
        isolate(at, base, branch);
        return attempt(parseModel(r.models[side]), {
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
  };
  const [a, b] = await Promise.all(SIDES.map(buildSide));
  if (a === undefined || b === undefined) throw new Error("a side didn't build");
  const tried = { A: a, B: b };
  for (const side of SIDES)
    if (tried[side].some((t) => outcomeOf(t) === "outage"))
      throw new Outage(`${r.models[side]}: ${tried[side].at(-1)?.text.trim().slice(-300) ?? ""}`);

  const wins = { A: a.find((t) => outcomeOf(t) === "won"), B: b.find((t) => outcomeOf(t) === "won") };
  const entry = (side: Side): Entry => {
    const win = wins[side];
    if (win)
      writeFileSync(join(runDir, `${side}.patch`), `${sh("git", ["diff", "--binary", base, "HEAD"], win.dir)}\n`);
    return {
      passed: win !== undefined,
      first: win?.k === 1,
      attempts: tried[side].map(attemptRow),
      costUSD: tried[side].reduce((s, t) => s + t.costUSD, 0),
      minutes: tried[side].reduce((s, t) => s + t.minutes, 0),
      changed: win?.changed ?? 0,
      flags: win
        ? findingsFor(issue, brief, win.dir, base)
            .filter((f) => !f.ok && !/^(title|message|Pi's)/.test(f.what))
            .map((f) => f.what)
        : [],
    };
  };
  const result: IssueResult = { ...plan, A: entry("A"), B: entry("B") };

  if (wins.A && wins.B) {
    const x = sideX(index);
    const room = join(work, "review");
    mkdirSync(room);
    for (const [label, side] of [["X", x] as const, ["Y", x === "A" ? "B" : "A"] as const]) {
      const at = join(room, label);
      renameSync(wins[side]?.dir ?? "", at);
      // One commit with a plain message: the builder's own message could give its model away.
      const who = ["-c", "user.name=Bakeoff builder", "-c", "user.email=bakeoff@honestonions.org"];
      const message = `Build of #${String(issue)}`;
      sh("git", [...who, "commit", "-q", "--amend", "--no-verify", "--reset-author", "-m", message], at);
    }
    for (let k = 1; k <= 2 && result.review === undefined; k++) {
      const session = await runSession(parseModel(r.reviewer), reviewPrompt(issue, briefFile), {
        cwd: room,
        sessionDir: join(runDir, `review-session-${String(k)}`),
        log: join(runDir, `review-${String(k)}.log`),
        env: builderEnv(briefFile),
        timeoutMin: r.timeoutMin,
      });
      if (session.outage) throw new Outage(`${r.reviewer}: ${session.text.trim().slice(-300)}`);
      result.review = readReview(session.text, x);
    }
  }
  if (!keep) rmSync(work, { recursive: true, force: true });
  return result;
}

/** The issues to build: the ones asked for, or `count` briefed ones that landed lately. */
function choose(asked: readonly number[], count: number, harden: boolean): Results["issues"] {
  const landed = landings(
    sh("git", [
      "log",
      "--no-renames",
      "--diff-filter=D",
      `--format=${LANDING_FORMAT}`,
      "--name-only",
      "origin/main",
      "--",
      "specs/",
    ]),
  );
  const specs = (rev: string, issue: number) =>
    sh("git", ["ls-tree", "-r", "--name-only", rev, `specs/${String(issue)}/`]) !== "";
  const one = (issue: number): Results["issues"][number] | undefined => {
    const open = () => ({ issue, base: sh("git", ["rev-parse", "origin/main"]), landedBy: "open" });
    if (specs("origin/main", issue)) return open();
    const l = landed.find((x) => x.issue === issue);
    // Briefing needs no provided tests, so a harden bakeoff takes any issue that has none yet.
    if (l === undefined) return harden ? open() : undefined;
    const who =
      l.email.startsWith("pi-") || l.email.startsWith("agent@")
        ? "Pi"
        : l.email.startsWith("claude-") || l.email.startsWith("driver@")
          ? "the driver"
          : "someone else";
    return { issue, base: sh("git", ["rev-parse", `${l.sha}^`]), landedBy: who };
  };
  // A hardener must not see the tests that were written for the issue, so it starts from before them.
  const unseen = (i: Results["issues"][number]) => (harden ? { ...i, base: baseWithoutSpecs(i.issue, i.base) } : i);
  if (asked.length > 0)
    return asked.map((issue) => {
      const found = one(issue);
      if (!found)
        throw new Error(`#${String(issue)} never had provided tests in specs/${String(issue)}/: brief it first`);
      return unseen(found);
    });
  const replays = landed.flatMap(({ issue }) => (specs("origin/main", issue) ? [] : (one(issue) ?? [])));
  const chosen = mixed(replays.slice(0, count * 4), count);
  if (chosen.length < count) throw new Error(`only ${String(chosen.length)} briefed issues have landed`);
  return chosen.map(unseen);
}

const TAKES_VALUE = ["--count", "--issues", "--reviewer", "--builder", "--timeout-min", "--resume"];

export interface Args {
  models: string[];
  count: number;
  issues: number[];
  reviewer: string;
  timeoutMin: number;
  resume: string | undefined;
  keep: boolean;
  dryRun: boolean;
  /** The model that builds both sides' briefs; set only with --harden. */
  builder: string | undefined;
}

/** Parses the command line; throws on anything it doesn't know, before a long run starts. */
export function readArgs(args: readonly string[]): Args {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const models: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (TAKES_VALUE.includes(arg)) {
      const value = args[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      values.set(arg, value);
    } else if (arg === "--keep" || arg === "--dry-run" || arg === "--harden") flags.add(arg);
    else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
    else models.push(arg);
  }
  const positive = (name: string, text: string) => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${name}: "${text}" isn't a positive whole number`);
    return n;
  };
  const resume = values.get("--resume");
  if (resume === undefined ? models.length !== 2 : models.length !== 0)
    throw new Error("name two models (claude:<model> or pi:<provider/model>), or only --resume <results dir>");
  const reviewer = values.get("--reviewer") ?? "claude:opus";
  if (values.has("--builder") && !flags.has("--harden")) throw new Error("--builder goes with --harden");
  const builder = flags.has("--harden")
    ? (values.get("--builder") ?? `pi:${modelFor("pi", process.env["PI_BUILD_MODEL"] ?? process.env["PI_MODEL"])}`)
    : undefined;
  for (const m of [...models, reviewer, ...(builder === undefined ? [] : [builder])]) parseModel(m);
  return {
    models,
    count: positive("--count", values.get("--count") ?? "8"),
    issues: (values.get("--issues")?.split(",") ?? []).map((n) => positive("--issues", n.trim())),
    reviewer,
    timeoutMin: positive("--timeout-min", values.get("--timeout-min") ?? "45"),
    resume,
    keep: flags.has("--keep"),
    dryRun: flags.has("--dry-run"),
    builder,
  };
}

async function main(): Promise<number> {
  let args: Args;
  try {
    args = readArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const root = join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "bakeoffs");
  let dir: string;
  let r: Results;
  if (args.resume === undefined) {
    sh("git", ["fetch", "-q", "origin"]);
    const [A = "", B = ""] = args.models;
    r = {
      models: { A, B },
      reviewer: args.reviewer,
      builder: args.builder,
      timeoutMin: args.timeoutMin,
      issues: choose(args.issues, args.count, args.builder !== undefined),
      done: [],
    };
    dir = join(root, new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
  } else {
    dir = resolve(args.resume);
    r = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as Results;
  }
  process.stdout.write(`A: ${r.models.A}\nB: ${r.models.B}\nReviewer: ${r.reviewer}\n`);
  if (r.builder !== undefined) process.stdout.write(`Builder: ${r.builder}\n`);
  for (const i of r.issues) process.stdout.write(`  #${String(i.issue)} from ${i.base.slice(0, 7)} (${i.landedBy})\n`);
  if (args.dryRun) return 0;

  const save = () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "results.json"), `${JSON.stringify(r, null, 2)}\n`);
    writeFileSync(join(dir, "report.md"), report(r));
  };
  save();
  process.stdout.write(`Results: ${dir}\n`);
  stopTogether();
  const builders = r.builder === undefined ? [] : [r.builder];
  const names = [...new Set([r.models.A, r.models.B, r.reviewer, ...builders])];
  const answers = await Promise.all(names.map((m, i) => ping(parseModel(m), join(dir, `ping-${String(i)}`))));
  const silent = names.flatMap((m, i) => (answers[i] ? [`${m} didn't answer: ${answers[i]}`] : []));
  if (silent.length > 0) {
    process.stderr.write(`${silent.join("\n")}\nNothing was built. Fix that, then: pnpm bakeoff --resume ${dir}\n`);
    return 1;
  }
  for (const [index, { issue }] of r.issues.entries()) {
    if (r.done.some((d) => d.issue === issue)) continue;
    try {
      const result = await (r.builder === undefined ? runIssue : runHardenIssue)(r, index, dir, args.keep);
      r.done.push(result);
      save();
      const said = (s: Side) => `${s} ${result[s].passed ? "passed" : "failed"}`;
      process.stdout.write(`#${String(issue)}: ${said("A")}, ${said("B")}, winner ${winner(result) ?? "unreviewed"}\n`);
    } catch (error) {
      if (!(error instanceof Outage)) throw error;
      process.stderr.write(
        `Stopped at #${String(issue)}: a model is out of usage or unreachable, which isn't its builds' fault.\n  ${error.message}\nWhen it's back: pnpm bakeoff --resume ${dir}\n`,
      );
      return 1;
    }
  }
  process.stdout.write(`\n${report(r)}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();

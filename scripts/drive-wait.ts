// What scripts/drive.sh asks while it waits out a Claude usage limit, when no model is there to judge (roadmap D12):
//   node scripts/drive-wait.ts main            exits 1 when main's last finished CI run or deploy failed: change nothing then
//   node scripts/drive-wait.ts next <limit>    prints the briefed issue to build next, or nothing
// It only picks what needs no judgment: a first build, of a brief whose files nothing else in flight changes. An issue
// that was ever launched is left to a Claude session, which knows whether it has a retry left. One issue per call, so
// builds start apart: two at once fight over .git/config.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WAITING_LABELS } from "./agent-merge.ts";
import { type Attempt, attempts } from "./deploy-plan.ts";
import { issuesIn } from "./pi-runs.ts";
import { briefOf, briefPaths, mentions } from "./review-check.ts";

/** How long an OUTAGE keeps new builds from starting. */
const OUTAGE_HOURS = 6;

export interface Briefed {
  issue: number;
  labels: readonly string[];
  /** The issue body. */
  body: string;
}

/** The files a brief's **Files** section lets the build change; empty when it has none. */
export function writesOf(body: string): Set<string> {
  const files = /^(?:- )?\*\*Files\b[^\n]*\n([\s\S]*?)(?=^(?:- )?\*\*|^#|(?![\s\S]))/m.exec(briefOf(body) ?? "")?.[1];
  return new Set([...briefPaths(files ?? "").named].filter((p) => !p.startsWith("specs/")));
}

/** Whether two sets of files (or folders, or a brief's short forms) have one in common. */
export function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return [...a].some((p) => mentions(b, p)) || [...b].some((p) => mentions(a, p));
}

/** The issues ever launched, from the names in ~/.pi/agent/runs (`41-<time>`, `launch-41.log`). */
export function launched(names: readonly string[]): Set<number> {
  return new Set(
    names.flatMap((name) => {
      const n = /^(?:([1-9]\d*)-|launch-([1-9]\d*)(?:-\d+-\d+)?\.log$)/.exec(name);
      return n ? [Number(n[1] ?? n[2])] : [];
    }),
  );
}

/**
 * The first issue in the queue that can start with nobody watching: never launched, waiting for nobody, and changing
 * no file that something in flight (a running build or an open PR) changes.
 */
export function pickBuild(
  queue: readonly Briefed[],
  before: ReadonlySet<number>,
  inFlight: readonly ReadonlySet<string>[],
): number | undefined {
  return queue.find((q) => {
    const writes = writesOf(q.body);
    return (
      !before.has(q.issue) &&
      !q.labels.some((l) => WAITING_LABELS.includes(l)) &&
      writes.size > 0 &&
      !inFlight.some((files) => overlap(writes, files))
    );
  })?.issue;
}

interface Run {
  status: string;
  conclusion: string | null;
}

/** Whether main's last finished run failed, from its runs, newest first. A run a newer push cancelled says nothing. */
export function mainIsRed(runs: readonly Run[]): boolean {
  const last = runs.find((r) => r.status === "completed" && !["cancelled", "skipped"].includes(r.conclusion ?? ""));
  return last !== undefined && last.conclusion !== "success";
}

/**
 * Whether production's last rollout failed, from the Deploy workflow's runs and the recorded rollouts, newest first. The
 * runs alone don't say: the runs that wait to retry a failed rollout, or have given up on it, pass.
 */
export function deployIsRed(runs: readonly Run[], tried: readonly Pick<Attempt, "state">[]): boolean {
  const running = runs.some((r) => r.status !== "completed");
  const settled = ["SUCCESS", "FAILURE", "ERROR"];
  const last = tried.find((a) => !running || settled.includes(a.state ?? ""));
  return mainIsRed(runs) || (last !== undefined && last.state !== "SUCCESS");
}

const run = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });

/** The issues of the running `pnpm pi:runs`. */
function building(): number[] {
  try {
    return run("pgrep", ["-af", "^node scripts/pi-runs.ts"])
      .split("\n")
      .flatMap((line) => issuesIn(line.split(/\s+/).slice(3)));
  } catch (error) {
    if ((error as { status?: unknown }).status === 1) return []; // pgrep's "none"
    throw error;
  }
}

/** Whether the newest finished run was an OUTAGE, a short while ago: another build would only meet it too. */
function outage(runs: string, names: readonly string[]): boolean {
  const newest = names
    .map((name) => join(runs, name, "summary.txt"))
    .filter((file) => existsSync(file))
    .map((file) => ({ file, at: statSync(file).mtimeMs }))
    .sort((a, b) => b.at - a.at)[0];
  return (
    newest !== undefined &&
    Date.now() - newest.at < OUTAGE_HOURS * 3_600_000 &&
    /^OUTAGE:/m.test(readFileSync(newest.file, "utf8"))
  );
}

function briefed(issue: number): Briefed {
  const { body, labels } = JSON.parse(run("gh", ["issue", "view", String(issue), "--json", "body,labels"])) as {
    body: string;
    labels: { name: string }[];
  };
  return { issue, body, labels: labels.map((l) => l.name) };
}

function next(limit: number): number | undefined {
  const now = building();
  if (now.length >= limit) return undefined;
  const runs = join(homedir(), ".pi", "agent", "runs");
  const names = existsSync(runs) ? readdirSync(runs) : [];
  if (outage(runs, names)) return undefined;
  const before = launched(names);
  const queue = (
    JSON.parse(run("pwsh", ["scripts/agent-queue.ps1", "-Briefed", "-Json"]) || "[]") as { Issue: number }[]
  ).filter((q) => !before.has(q.Issue));
  if (queue.length === 0) return undefined;
  const prs = JSON.parse(run("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", "files"])) as {
    files: { path: string }[];
  }[];
  return pickBuild(
    queue.map((q) => briefed(q.Issue)),
    before,
    [...now.map((n) => writesOf(briefed(n).body)), ...prs.map((p) => new Set(p.files.map((f) => f.path)))],
  );
}

function main([command, arg]: readonly string[]): number {
  if (command === "main") {
    const fields = ["--branch", "main", "--limit", "20", "--json", "status,conclusion"];
    const runs = (workflow: string) =>
      JSON.parse(run("gh", ["run", "list", "--workflow", workflow, ...fields])) as Run[];
    const red = [
      ...(mainIsRed(runs("CI")) ? ["CI"] : []),
      ...(deployIsRed(runs("Deploy"), attempts()) ? ["Deploy"] : []),
    ];
    if (red.length > 0) process.stderr.write(`red on main: ${red.join(", ")}\n`);
    return red.length > 0 ? 1 : 0;
  }
  if (command === "next" && /^[1-9]$/.test(arg ?? "")) {
    const issue = next(Number(arg));
    if (issue !== undefined) process.stdout.write(`${String(issue)}\n`);
    return 0;
  }
  process.stderr.write("usage: node scripts/drive-wait.ts <main | next <builds at once, 1 to 9>>\n");
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

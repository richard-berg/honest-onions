// Unattended, best-of-N builds of one briefed issue (technical-design ADR-017). Run it INSIDE the
// devcontainer, from the clone's root, with VS Code attached (git and gh borrow its credentials):
//   pnpm pi:runs <issue> [--attempts 3] [--model <id>] [--timeout-min 45] [--dry-run]
//   pnpm pi:runs --clean <issue> [--keep <attempt>]
// Each attempt is `pi -p` with .pi/prompts/build.md in its own git worktree (~/runs/<issue>-<k>, branch
// run/<issue>-<k>), all in parallel. The guard refuses every protected edit whose text isn't exactly the
// brief's (HON_BRIEF_FILE), and nothing is pushed. When all have finished, each is checked with
// `pnpm verify --all`, and the winner is the attempt with one commit, a passing verify, and no spec
// question, with the smallest diff (then the lowest cost). The summary says how to review and land it.
// Sessions go to ~/.pi/agent/sessions/runs/<issue>/, on the persisted volume, for review-build.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Attempt {
  k: number;
  branch: string;
  dir: string;
  sessionDir: string;
  /** pi's exit code; null when it was killed (timedOut). */
  exit: number | null;
  timedOut: boolean;
  /** Commits on the branch past origin/main. */
  commits: number;
  verifyOk: boolean;
  /** Lines added plus lines removed against origin/main. */
  changed: number;
  /** The final message's `RESULT:` line, or "(no RESULT line)". */
  result: string;
  specQuestion: boolean;
  costUSD: number;
}

/** The attempt to keep: one commit, verify passing, no spec question; smallest diff, then cheapest. */
export function pick(attempts: readonly Attempt[]): Attempt | undefined {
  return attempts
    .filter((a) => a.commits === 1 && a.verifyOk && !a.specQuestion && !a.timedOut)
    .sort((a, b) => a.changed - b.changed || a.costUSD - b.costUSD || a.k - b.k)[0];
}

/** The build prompt for one attempt: the template without its frontmatter, with its placeholders filled. */
export function promptFor(template: string, issue: number, briefFile: string, branch: string): string {
  return template
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .replaceAll("$1", String(issue))
    .replaceAll("$BRIEF_FILE", briefFile)
    .replaceAll("$BRANCH", branch);
}

/** What a Pi session cost: the sum of its assistant messages' reported cost. */
export function sessionCost(jsonl: string): number {
  let total = 0;
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { message?: { role?: string; usage?: { cost?: { total?: number } } } };
      if (e.message?.role === "assistant") total += e.message.usage?.cost?.total ?? 0;
    } catch {
      // A session killed mid-write can end in a partial line.
    }
  }
  return total;
}

/** The final message's RESULT line, and whether it holds a SPEC QUESTION block. */
export function readOutcome(output: string): { result: string; specQuestion: boolean } {
  const result = /^RESULT: .*$/m.exec(output)?.[0] ?? "(no RESULT line)";
  return { result, specQuestion: /^\s*SPEC QUESTION #\d+/m.test(output) };
}

/** Lines added plus removed, from `git diff --shortstat`. */
export function changedLines(shortstat: string): number {
  const n = (re: RegExp) => Number(re.exec(shortstat)?.[1] ?? 0);
  return n(/(\d+) insertions?/) + n(/(\d+) deletions?/);
}

/** The run's summary table, the winner, and how to review and land it. */
export function summary(issue: number, attempts: readonly Attempt[], winner: Attempt | undefined): string {
  const rows = attempts.map(
    (a) =>
      `  ${String(a.k)}  ${a.branch.padEnd(16)} commits ${String(a.commits)}  verify ${a.verifyOk ? "pass" : "FAIL"}  ` +
      `±${String(a.changed).padEnd(5)} $${a.costUSD.toFixed(3)}  ${a.timedOut ? "TIMED OUT " : ""}${a.specQuestion ? "SPEC QUESTION " : ""}${a.result}`,
  );
  const lines = [`Unattended runs of #${String(issue)}:`, ...rows, ""];
  if (winner) {
    lines.push(
      `Winner: attempt ${String(winner.k)} (${winner.branch}), session in ${winner.sessionDir}`,
      "Review it before it lands (on the host, in Claude Code: review-build, with the session id and the branch's sha).",
      "Then, with the operator's OK, land it from the container's clone:",
      `  git checkout main && git pull --rebase && git cherry-pick ${winner.branch} && git push`,
      `  pnpm pi:runs --clean ${String(issue)}`,
    );
  } else {
    lines.push(
      "No attempt qualifies. Read each attempt's final message (<run dir>/<k>.out): a SPEC QUESTION goes to /fix-spec",
      "in Claude Code; anything else is a brief gap for review-build. Clean up with:",
      `  pnpm pi:runs --clean ${String(issue)}`,
    );
  }
  return lines.join("\n");
}

const sh = (cmd: string, args: string[], cwd?: string) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function clean(issue: number, keep: number | undefined): void {
  const runs = join(homedir(), "runs");
  for (const name of existsSync(runs) ? readdirSync(runs) : []) {
    const k = Number(new RegExp(`^${String(issue)}-(\\d+)$`).exec(name)?.[1]);
    if (!Number.isInteger(k) || k === keep) continue;
    sh("git", ["worktree", "remove", "--force", join(runs, name)]);
    try {
      sh("git", ["branch", "-D", `run/${String(issue)}-${String(k)}`]);
    } catch {
      // Already gone.
    }
    process.stdout.write(`removed attempt ${String(k)}\n`);
  }
  sh("git", ["worktree", "prune"]);
}

function runPi(
  a: Attempt,
  prompt: string,
  model: string | undefined,
  briefFile: string,
  out: string,
  timeoutMin: number,
) {
  return new Promise<void>((resolve) => {
    // The guard is named explicitly: with nobody watching, it must not depend on project discovery.
    const guard = ["-e", ".pi/extensions/guard/index.ts"];
    const args = [
      "--approve",
      ...guard,
      "-p",
      "--session-dir",
      a.sessionDir,
      ...(model ? ["--model", model] : []),
      prompt,
    ];
    const child = spawn("pi", args, {
      cwd: a.dir,
      env: { ...process.env, HON_BRIEF_FILE: briefFile },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMin * 60_000,
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.stderr.on("data", (c: Buffer) => chunks.push(c));
    child.on("close", (code, signal) => {
      a.exit = code;
      a.timedOut = signal !== null;
      writeFileSync(out, Buffer.concat(chunks));
      resolve();
    });
  });
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const cleanArg = option(args, "--clean");
  if (cleanArg !== undefined) {
    const keep = option(args, "--keep");
    clean(Number(cleanArg), keep === undefined ? undefined : Number(keep));
    return 0;
  }
  const issue = Number(args[0]);
  if (!Number.isInteger(issue) || issue <= 0) {
    process.stderr.write("usage: pnpm pi:runs <issue> [--attempts 3] [--model <id>] [--timeout-min 45] [--dry-run]\n");
    return 2;
  }
  const attempts = Number(option(args, "--attempts") ?? 3);
  const model = option(args, "--model");
  const timeoutMin = Number(option(args, "--timeout-min") ?? 45);
  const dryRun = args.includes("--dry-run");

  // The issue must be on the briefed frontier, as /issue requires.
  const queue = JSON.parse(sh("pwsh", ["scripts/agent-queue.ps1", "-Briefed", "-Json"]) || "[]") as unknown;
  const listed = (Array.isArray(queue) ? queue : [queue]) as { Issue?: number }[];
  if (!listed.some((row) => row.Issue === issue)) {
    process.stderr.write(
      `#${String(issue)} isn't in agent-queue.ps1 -Briefed (Ready, Agent, unblocked, agent-brief).\n`,
    );
    return 1;
  }
  sh("git", ["fetch", "-q", "origin"]);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const runDir = join(homedir(), ".pi", "agent", "runs", `${String(issue)}-${stamp}`);
  mkdirSync(runDir, { recursive: true });
  const briefFile = join(runDir, "brief.md");
  writeFileSync(briefFile, sh("gh", ["issue", "view", String(issue), "--json", "body", "--jq", ".body"]));
  const template = readFileSync(".pi/prompts/build.md", "utf8");

  const runs: Attempt[] = [];
  for (let k = 1; k <= attempts; k++) {
    const dir = join(homedir(), "runs", `${String(issue)}-${String(k)}`);
    const branch = `run/${String(issue)}-${String(k)}`;
    if (existsSync(dir)) {
      process.stderr.write(`${dir} exists from an earlier run: pnpm pi:runs --clean ${String(issue)}\n`);
      return 1;
    }
    sh("git", ["worktree", "add", "-q", "-b", branch, dir, "origin/main"]);
    if (!dryRun) sh("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--silent"], dir);
    const sessionDir = join(homedir(), ".pi", "agent", "sessions", "runs", String(issue), `${stamp}-${String(k)}`);
    mkdirSync(sessionDir, { recursive: true });
    runs.push({
      k,
      branch,
      dir,
      sessionDir,
      exit: null,
      timedOut: false,
      commits: 0,
      verifyOk: false,
      changed: 0,
      result: "(no RESULT line)",
      specQuestion: false,
      costUSD: 0,
    });
  }
  if (dryRun) {
    for (const a of runs)
      process.stdout.write(`attempt ${String(a.k)}: pi in ${a.dir} on ${a.branch}, sessions in ${a.sessionDir}\n`);
    process.stdout.write(`prompt:\n${promptFor(template, issue, briefFile, runs[0]?.branch ?? "")}\n`);
    process.stdout.write(`dry run: nothing ran. Clean up with: pnpm pi:runs --clean ${String(issue)}\n`);
    return 0;
  }

  try {
    sh("pwsh", ["scripts/agent-queue.ps1", "-Issue", String(issue), "-SetStatus", "In progress"]);
  } catch {
    process.stderr.write("couldn't set the Project status to In progress; carrying on\n");
  }
  process.stdout.write(`started ${String(attempts)} attempt(s) of #${String(issue)}; logs in ${runDir}\n`);
  await Promise.all(
    runs.map((a) =>
      runPi(
        a,
        promptFor(template, issue, briefFile, a.branch),
        model,
        briefFile,
        join(runDir, `${String(a.k)}.out`),
        timeoutMin,
      ),
    ),
  );

  // Judge each attempt one at a time: parallel verify runs would only fight over the CPU.
  for (const a of runs) {
    Object.assign(a, readOutcome(readFileSync(join(runDir, `${String(a.k)}.out`), "utf8")));
    a.commits = Number(sh("git", ["rev-list", "--count", "origin/main..HEAD"], a.dir));
    a.changed = changedLines(sh("git", ["diff", "--shortstat", "origin/main", "HEAD"], a.dir));
    a.costUSD = readdirSync(a.sessionDir)
      .filter((f) => f.endsWith(".jsonl"))
      .reduce((sum, f) => sum + sessionCost(readFileSync(join(a.sessionDir, f), "utf8")), 0);
    try {
      execFileSync("pnpm", ["verify", "--all"], { cwd: a.dir, stdio: "ignore" });
      a.verifyOk = true;
    } catch {
      a.verifyOk = false;
    }
  }
  const text = summary(issue, runs, pick(runs));
  writeFileSync(join(runDir, "summary.txt"), `${text}\n`);
  process.stdout.write(`${text}\n(also in ${join(runDir, "summary.txt")})\n`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();

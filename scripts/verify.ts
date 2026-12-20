// The one validation command for agents (AGENTS.md). It formats the files you changed, then runs every CI
// check and prints only what failed, trimmed. The repo is small, so every check always runs in full.
//   pnpm verify          formats changed files (vs origin/main, uncommitted and untracked included) first
//   pnpm verify --all    writes nothing: exactly what CI runs. Use it before pushing.
// Either way it lists changed golden files (fixtures, reference data, landed tests) first: the brief must name
// each one. Run it as is, never behind a pipe or a redirect (the Pi guard refuses both).
// The checks run at once, and print in a fixed order when all are done. When the files are exactly as they
// were at the last run that passed (same base, commit, changes, and untracked files), it reports that pass
// instead of running everything again: that's what makes `pnpm verify` then `pnpm verify --all` cheap.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = process.env["VERIFY_BASE"] ?? "origin/main";
const KEEP = 60; // lines kept from each end of a failing step's output
const STEP_TIMEOUT_MS = 5 * 60_000; // no check takes two minutes today; a hang fails with a message
const PASS_FILE = "node_modules/.cache/verify/last-pass";

export function trim(output: string, keep = KEEP): string {
  const lines = output.trimEnd().split(/\r?\n/);
  if (lines.length <= keep * 2) return lines.join("\n");
  const cut = lines.length - keep * 2;
  return [
    ...lines.slice(0, keep),
    `… ${cut} lines cut; rerun the step shown above to see them …`,
    ...lines.slice(-keep),
  ].join("\n");
}

/** Golden files: the contract the engines are tested against. A change to one must be in the brief. */
export function goldenChanges(changes: readonly { status: string; file: string }[]): string[] {
  return changes
    .filter(
      ({ status, file }) =>
        file.startsWith("fixtures/") ||
        file.startsWith("packages/reference-data/") ||
        // An existing test's assertions; new test files (status A or untracked) are ordinary work.
        (status !== "A" && status !== "?" && /^(packages|apps)\/[^/]+\/test\//.test(file)),
    )
    .map(({ status, file }) => `${status} ${file}`);
}

function run(command: string): { ok: boolean; output: string } {
  const result = spawnSync(command, {
    shell: true,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    maxBuffer: 256 * 1024 * 1024,
    timeout: STEP_TIMEOUT_MS,
  });
  if (result.error && "code" in result.error && result.error.code === "ETIMEDOUT")
    return {
      ok: false,
      output: `Timed out after ${STEP_TIMEOUT_MS / 60_000} minutes and was stopped. Something is hanging (a test that never finishes, or a command waiting for input); it isn't a slow machine. Run the step on its own to see where it stops.`,
    };
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

export type StepResult = { name: string; command: string; ok: boolean; output: string };

const timedOutMessage = (ms: number) =>
  `Timed out after ${ms / 60_000} minutes and was stopped. Something is hanging (a test that never finishes, or a command waiting for input); it isn't a slow machine. Run the step on its own to see where it stops.`;

/** Runs one shell command, killing its whole process tree if it outlives timeoutMs. */
function runAsync(command: string, timeoutMs: number): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => {
    const posix = process.platform !== "win32";
    const child = spawn(command, {
      shell: true,
      detached: posix, // its own process group, so a timeout can kill vitest's workers too
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      const pid = child.pid;
      if (pid === undefined) return;
      if (posix) process.kill(-pid, "SIGKILL");
      else spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ ok: false, output: `${output}${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done(timedOut ? { ok: false, output: timedOutMessage(timeoutMs) } : { ok: code === 0, output });
    });
  });
}

/** Runs every step at once and returns their results in the steps' order. */
export function runSteps(
  steps: readonly (readonly [name: string, command: string])[],
  timeoutMs = STEP_TIMEOUT_MS,
): Promise<StepResult[]> {
  return Promise.all(
    steps.map(async ([name, command]) => ({ name, command, ...(await runAsync(command, timeoutMs)) })),
  );
}

/** A hash of everything a check reads from git's view of the tree: base, commit, changes, untracked files. */
export function fingerprint(parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(`${part.length}:${part}`);
  return hash.digest("hex");
}

function treeFingerprint(): string {
  const untracked = run("git ls-files --others --exclude-standard -z")
    .output.split("\0")
    .filter((file) => file !== "")
    .sort();
  return fingerprint([
    run(`git rev-parse ${BASE} HEAD`).output,
    run("git diff HEAD --binary").output,
    ...untracked.flatMap((file) => [file, readFileSync(file, "latin1")]),
  ]);
}

function lastPass(): { fingerprint: string; at: string } | undefined {
  try {
    const [print = "", at = ""] = readFileSync(PASS_FILE, "utf8").split("\n");
    return { fingerprint: print, at };
  } catch {
    return undefined;
  }
}

function changes(): { status: string; file: string }[] {
  const tracked = run(`git diff --name-status --no-renames ${BASE}`).output;
  const untracked = run("git ls-files --others --exclude-standard").output;
  const rows = [
    ...tracked.split(/\r?\n/).map((line) => {
      const [status = "", file = ""] = line.split("\t");
      return { status: status.trim(), file: file.trim() };
    }),
    ...untracked.split(/\r?\n/).map((file) => ({ status: "?", file: file.trim() })),
  ];
  return rows.filter((r) => r.file !== "");
}

if (import.meta.main) {
  const all = process.argv.includes("--all");
  const changed = changes();

  if (!all) {
    // Formatting is never worth a failed check: fix it first. Quoted for paths with spaces.
    const files = changed.filter((c) => c.status !== "D").map((c) => `"${c.file}"`);
    if (files.length > 0) run(`pnpm exec prettier --write --ignore-unknown --log-level warn ${files.join(" ")}`);
  }

  const golden = goldenChanges(changed);
  if (golden.length > 0)
    console.log(
      [
        `GOLDEN FILES CHANGED (vs ${BASE}). The brief's Files list must name each one; if it doesn't, undo the change and stop:`,
        ...golden.map((g) => `  ${g}`),
        "",
      ].join("\n"),
    );

  const steps: [name: string, command: string][] = [
    ["typecheck", "pnpm run --silent typecheck"],
    ["lint", "pnpm run --silent lint"],
    ["test", "pnpm exec vitest run --reporter=dot"],
    ["fixtures (hon check)", "pnpm run --silent hon check"],
    ["build (apps)", "pnpm run --silent build"],
    ["format", "pnpm exec prettier --check --log-level warn ."],
    ["action pins", "node scripts/check-action-pins.ts"],
  ];

  const print = treeFingerprint();
  const previous = lastPass();
  if (previous?.fingerprint === print) {
    console.log(
      `verify: all checks passed${all ? " (CI's set, nothing written)" : ""}. Nothing has changed since the run that passed at ${previous.at}, so nothing ran again.`,
    );
    process.exit(0);
  }

  const results = await runSteps(steps);
  let failed = 0;
  for (const { name, command, ok, output } of results) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    if (!ok) {
      failed += 1;
      console.log(`  $ ${command}\n${trim(output)}\n`);
    }
  }
  if (failed === 0) {
    mkdirSync("node_modules/.cache/verify", { recursive: true });
    writeFileSync(PASS_FILE, `${print}\n${new Date().toISOString().slice(11, 19)} UTC\n`);
  }
  console.log(
    failed === 0
      ? `verify: all checks passed${all ? " (CI's set, nothing written)" : ""}.`
      : `verify: ${failed} check(s) failed. Fix the first failure, then run pnpm verify again.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

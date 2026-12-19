// The one validation command for agents (AGENTS.md). It formats the files you changed, then runs every CI
// check and prints only what failed, trimmed. The repo is small, so every check always runs in full.
//   pnpm verify          formats changed files (vs origin/main, uncommitted and untracked included) first
//   pnpm verify --all    writes nothing: exactly what CI runs. Use it before pushing.
// Either way it lists changed golden files (fixtures, reference data, landed tests) first: the brief must name
// each one. Run it as is, never behind a pipe or a redirect (the Pi guard refuses both).
import { spawnSync } from "node:child_process";

const BASE = process.env["VERIFY_BASE"] ?? "origin/main";
const KEEP = 60; // lines kept from each end of a failing step's output
const STEP_TIMEOUT_MS = 5 * 60_000; // no check takes a minute today; a hang fails with a message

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

  let failed = 0;
  for (const [name, command] of steps) {
    const { ok, output } = run(command);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    if (!ok) {
      failed += 1;
      console.log(`  $ ${command}\n${trim(output)}\n`);
    }
  }
  console.log(
    failed === 0
      ? `verify: all checks passed${all ? " (CI's set, nothing written)" : ""}.`
      : `verify: ${failed} check(s) failed. Fix the first failure, then run pnpm verify again.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

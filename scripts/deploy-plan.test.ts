import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { expect, test } from "vitest";
import { type Attempt, deployNeeded, migrationNeeded, plan } from "./deploy-plan.ts";

const APP = "apps/api/src/main.ts";
const SQL = "packages/db/migrations/0099_x.sql";
const attempt = (sha: string, state: string | null = "SUCCESS"): Attempt => ({
  sha,
  state,
  createdAt: "2026-12-01T00:00:00Z",
});
/** `changedSince` from a table; a commit that isn't in it is not behind the target. */
const since = (files: Record<string, string[]>) => (sha: string) => files[sha];

test("the first rollout, and a forced one, deploy and migrate", () => {
  expect(plan([], false, since({}))).toMatchObject({ deploy: true, migrate: true });
  expect(plan([attempt("a")], true, since({ a: [] }))).toMatchObject({ deploy: true, migrate: true });
});

test("after a success, only a change to the image deploys, and only a database change migrates", () => {
  const after = (files: string[]) => plan([attempt("a")], false, since({ a: files }));
  expect(after(["docs/runbook.md"])).toMatchObject({ deploy: false, migrate: false });
  expect(after([APP])).toMatchObject({ deploy: true, migrate: false });
  expect(after([APP, SQL])).toMatchObject({ deploy: true, migrate: true });
});

test("reverting a failed rollout deploys, though nothing differs from the last good one", () => {
  const tried = [attempt("bad", "FAILURE"), attempt("good")];
  expect(plan(tried, false, since({ bad: [APP], good: [] }))).toMatchObject({ deploy: true });
});

test("whatever follows a failed rollout migrates, even when no database file changed", () => {
  // The failed one may have been forced after a restore: the same commit as the good one, on an older database.
  const tried = [attempt("a", "FAILURE"), attempt("a")];
  expect(plan(tried, false, since({ a: [APP] }))).toMatchObject({ deploy: true, migrate: true });
  const later = Date.parse("2026-12-02T00:00:00Z");
  expect(plan(tried, false, since({ a: [] }), later)).toMatchObject({ deploy: true, migrate: true });
});

test("never goes back to an older commit by itself", () => {
  expect(plan([attempt("newer")], false, since({}))).toMatchObject({ deploy: false });
});

test("dependencies and the migration runner count as database changes", () => {
  for (const file of [
    "packages/db/src/jobs.ts",
    "packages/db/package.json",
    "apps/api/src/migrate.ts",
    "pnpm-lock.yaml",
  ])
    expect(migrationNeeded([file]), file).toBe(true);
  expect(migrationNeeded(["packages/db/test/jobs.test.ts", APP])).toBe(false);
});

/** Whether Docker sends a file to the build: the last .dockerignore pattern to match it or a folder above it wins. */
function inImage(file: string, patterns: readonly string[]): boolean {
  const paths = file.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));
  const last = patterns.findLast((p) => paths.some((path) => matchesGlob(path, p.replace(/^!/, ""))));
  return last?.startsWith("!") ?? false; // The first pattern, `*`, leaves out the rest, dotfiles too, which Node's `*` skips.
}

test("deployNeeded agrees with .dockerignore on every tracked file", () => {
  const patterns = readFileSync(".dockerignore", "utf8")
    .split(/\r?\n/)
    .filter((line) => line !== "" && !line.startsWith("#"));
  expect(patterns[0]).toBe("*");
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  // They aren't in the image, but they decide what is, or how it's rolled out.
  const rollout = ["Dockerfile", ".dockerignore", "infra/deploy.sh"];
  const expected = files.filter((f) => rollout.includes(f) || (inImage(f, patterns) && !f.endsWith(".md")));
  expect(expected).toContain(APP);
  expect(files.filter((f) => deployNeeded([f]))).toEqual(expected);
});

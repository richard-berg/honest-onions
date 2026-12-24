import { expect, test } from "vitest";
import { type Attempt, plan } from "./deploy-plan.ts";

const minute = 60_000;
const failed = (sha: string, state: string | null = "FAILURE"): Attempt => ({
  sha,
  state,
  createdAt: "2026-12-01T00:00:00Z",
});
const start = Date.parse("2026-12-01T00:00:00Z");
const good = { sha: "good", state: "SUCCESS" };
const unchanged = () => ["README.md"];

test("retry failed and abandoned deployments after 30 minutes, then 60, then stop", () => {
  for (const state of ["FAILURE", "ERROR", "IN_PROGRESS", null]) {
    const first = [failed("a", state), good, failed("older")];
    const second = [failed("docs"), ...first];
    expect(plan(first, false, unchanged, start + 30 * minute - 1).deploy).toBe(false);
    expect(plan(first, false, unchanged, start + 30 * minute)).toMatchObject({ deploy: true, migrate: false });
    expect(plan(second, false, unchanged, start + 60 * minute - 1).deploy).toBe(false);
    expect(plan(second, false, unchanged, start + 60 * minute).deploy).toBe(true);
    const exhausted = [failed("more-docs"), ...second];
    expect(plan(exhausted, false, unchanged, start + 1440 * minute).deploy).toBe(false);
    expect(plan(exhausted, true, unchanged, start)).toMatchObject({ deploy: true, migrate: true });
  }
});

test("a workflow or planner fix recovers immediately after failure and stays idle after success", () => {
  const exhausted = [failed("a"), failed("a"), failed("a"), good];
  for (const path of [".github/workflows/deploy.yml", "scripts/deploy-plan.ts"]) {
    const changed = (sha: string) => (sha === "fixed" ? [] : [path]);
    expect(plan([good], false, changed, start).deploy).toBe(false);
    expect(plan(exhausted, false, changed, start)).toMatchObject({ deploy: true, migrate: false });
    expect(plan([failed("fixed"), ...exhausted], false, changed, start + 30 * minute).deploy).toBe(true);
  }
});

test("retries preserve outstanding migrations and never automatically roll back", () => {
  const history = [failed("a"), good];
  const now = start + 60 * minute;
  const changed = (sha: string) => (sha === "good" ? ["packages/db/migrations/001.sql"] : []);
  expect(plan(history, false, changed, now)).toMatchObject({ deploy: true, migrate: true });
  expect(plan(history, false, () => undefined, now).deploy).toBe(false);
});

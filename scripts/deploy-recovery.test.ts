import { expect, test } from "vitest";
import { type Attempt, plan } from "./deploy-plan.ts";

const minute = 60_000;
const failed = (sha: string, state: string | null = "FAILURE"): Attempt => ({
  sha,
  state,
  createdAt: "2026-12-01T00:00:00Z",
});
const start = Date.parse("2026-12-01T00:00:00Z");
const good = failed("good", "SUCCESS");
const unchanged = () => ["README.md"];

test("on the half-hour schedule, a failure is retried at the next run, then an hour later, then not at all", () => {
  let history: Attempt[] = [];
  const tried: number[] = [];
  for (let run = 0; run < 48 * 30; run += 30) {
    // The plan reads the clock a little before its own attempt is recorded.
    if (!plan(history, false, unchanged, start + run * minute).deploy) continue;
    tried.push(run);
    const createdAt = new Date(start + run * minute + 30_000).toISOString();
    history = [{ sha: "a", state: "FAILURE", createdAt }, ...history];
  }
  expect(tried).toEqual([0, 30, 90]);
});

test("retry failed and abandoned deployments after 25 minutes, then 55, then stop", () => {
  for (const state of ["FAILURE", "ERROR", "IN_PROGRESS", null]) {
    const first = [failed("a", state), good, failed("older")];
    const second = [failed("docs"), ...first];
    expect(plan(first, false, unchanged, start + 25 * minute - 1).deploy).toBe(false);
    expect(plan(first, false, unchanged, start + 25 * minute)).toMatchObject({ deploy: true, migrate: true });
    expect(plan(second, false, unchanged, start + 55 * minute - 1).deploy).toBe(false);
    expect(plan(second, false, unchanged, start + 55 * minute).deploy).toBe(true);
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
    expect(plan(exhausted, false, changed, start)).toMatchObject({ deploy: true, migrate: true });
    expect(plan([failed("fixed"), ...exhausted], false, changed, start + 30 * minute).deploy).toBe(true);
  }
});

test("retries never automatically roll back", () => {
  expect(plan([failed("a"), good], false, () => undefined, start + 60 * minute).deploy).toBe(false);
});

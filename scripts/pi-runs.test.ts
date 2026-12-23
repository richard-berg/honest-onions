import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Attempt } from "./builder.ts";
import { issuesIn, reviewPass, reviewPromptFor, summary, titleOf } from "./pi-runs.ts";

const attempt = (k: number, over: Partial<Attempt> = {}): Attempt => ({
  k,
  branch: `run/41-${String(k)}`,
  dir: `/home/vscode/runs/41-${String(k)}`,
  sessionDir: `/s/${String(k)}`,
  text: "",
  minutes: 6,
  timedOut: false,
  outage: false,
  commits: 1,
  verifyOk: true,
  changed: 100,
  result: "RESULT: committed abc1234",
  specQuestion: false,
  rejected: "",
  costUSD: 0.2,
  ...over,
});

test("the summary names the build that passed and how to land it", () => {
  const runs = [attempt(1, { verifyOk: false }), attempt(2)];
  const won = summary(41, runs, 2);
  expect(won).toContain("Winner: attempt 2 (run/41-2)");
  expect(won).toContain("git push origin run/41-2:pi/41");
  expect(summary(41, runs, 2, "Pushed as pi/41: https://github.com/o/r/pull/9")).toContain("Pushed as pi/41: https://");
});

test("without one, the summary says what the driver does next", () => {
  const failed = attempt(1, { verifyOk: false });
  const stopped = attempt(1, { commits: 0, specQuestion: true });
  expect(summary(41, [failed, { ...failed, k: 2 }], 2)).toMatch(/^FAILED: 2 attempt\(s\).*ESCALATE/m);
  expect(summary(41, [stopped], 2)).toContain("pnpm pi:runs 41 --attempts 1");
  expect(summary(41, [stopped], 1)).toContain("ESCALATE");
  expect(summary(41, [failed, { ...stopped, k: 2 }], 2)).toContain("ESCALATE");
  const outage = summary(41, [attempt(1, { commits: 0, outage: true })], 2);
  expect(outage).toContain("OUTAGE");
  expect(outage).not.toContain("ESCALATE");
});

test("reads the issue numbers, skipping options and their values", () => {
  expect(issuesIn(["140", "141", "--attempts", "2", "--model", "x", "142", "--no-push"])).toEqual([140, 141, 142]);
  expect(issuesIn(["--dry-run"])).toEqual([]);
});

test("a PR's title is the commit message's first line, even with no blank line after it", () => {
  expect(titleOf("apps: web grocery list (#176)\n- a bullet\n  wrapped\n")).toBe("apps: web grocery list (#176)");
  expect(titleOf("apps: x (#1)\n\n- a bullet\n")).toBe("apps: x (#1)");
});

test("the fresh-eyes prompt asks for an explicit pass or fix line and names the branch and worktree", () => {
  const prompt = reviewPromptFor(readFileSync(".pi/prompts/fresh-eyes.md", "utf8"), 41, "run/41-1", "/runs/41-1");
  expect(prompt).toContain("issue #41");
  expect(prompt).toContain("run/41-1");
  expect(prompt).toContain("/runs/41-1");
  expect(prompt).toMatch(/REVIEW: pass/);
  expect(prompt).not.toContain("$1");
  expect(reviewPass("REVIEW: pass\nall good")).toBe(true);
  expect(reviewPass("REVIEW: fix (1)\nbad")).toBe(false);
  expect(reviewPass("no verdict")).toBe(false);
});

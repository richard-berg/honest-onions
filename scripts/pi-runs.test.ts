import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  type Attempt,
  changedLines,
  pick,
  promptFor,
  readOutcome,
  sessionCost,
  titleOf,
  summary,
  issuesIn,
} from "./pi-runs.ts";

const attempt = (k: number, over: Partial<Attempt> = {}): Attempt => ({
  k,
  branch: `run/41-${String(k)}`,
  dir: `/home/vscode/runs/41-${String(k)}`,
  sessionDir: `/home/vscode/.pi/agent/sessions/runs/41/s-${String(k)}`,
  exit: 0,
  timedOut: false,
  commits: 1,
  verifyOk: true,
  changed: 100,
  result: "RESULT: committed abc1234",
  specQuestion: false,
  costUSD: 0.2,
  ...over,
});

test("the winner has one commit, a passing verify, and no spec question; smallest diff, then cheapest", () => {
  const runs = [
    attempt(1, { changed: 80, verifyOk: false }),
    attempt(2, { changed: 120, costUSD: 0.1 }),
    attempt(3, { changed: 90, costUSD: 0.3 }),
    attempt(4, { changed: 90, costUSD: 0.25 }),
    attempt(5, { changed: 10, commits: 0, specQuestion: true }),
    attempt(6, { changed: 10, commits: 2 }),
    attempt(7, { changed: 10, timedOut: true }),
  ];
  expect(pick(runs)?.k).toBe(4);
  expect(pick(runs.filter((a) => a.k !== 3 && a.k !== 4 && a.k !== 2))).toBeUndefined();
});

test("fills the build prompt's placeholders and drops its frontmatter", () => {
  const template = readFileSync(".pi/prompts/build.md", "utf8");
  const prompt = promptFor(template, 41, "/home/vscode/.pi/agent/runs/41-x/brief.md", "run/41-2");
  expect(prompt.startsWith("Build GitHub issue #41, **unattended**.")).toBe(true);
  expect(prompt).toContain("`/home/vscode/.pi/agent/runs/41-x/brief.md`");
  expect(prompt).toContain("branch `run/41-2`");
  expect(prompt).not.toMatch(/\$1|\$BRIEF_FILE|\$BRANCH|^---/m);
});

test("reads a session's cost, and an attempt's RESULT line and spec question", () => {
  const jsonl = [
    '{"type":"session"}',
    '{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":0.012}}}}',
    '{"type":"message","message":{"role":"user"}}',
    '{"type":"message","message":{"role":"assistant","usage":{"cost":{"total":0.003}}}}',
    '{"type":"mess',
  ].join("\n");
  expect(sessionCost(jsonl)).toBeCloseTo(0.015);
  expect(readOutcome("…\nRESULT: committed abc1234\n\nSummary")).toEqual({
    result: "RESULT: committed abc1234",
    specQuestion: false,
  });
  expect(readOutcome("RESULT: stopped at step 3: test bug\n````text\nSPEC QUESTION #41\nTest: …")).toEqual({
    result: "RESULT: stopped at step 3: test bug",
    specQuestion: true,
  });
  expect(readOutcome("it crashed").result).toBe("(no RESULT line)");
});

test("counts changed lines from git's shortstat", () => {
  expect(changedLines(" 5 files changed, 169 insertions(+), 13 deletions(-)")).toBe(182);
  expect(changedLines(" 1 file changed, 1 insertion(+)")).toBe(1);
  expect(changedLines("")).toBe(0);
});

test("the summary names the winner and how to land it, or what to do when none qualifies", () => {
  const runs = [attempt(1), attempt(2, { verifyOk: false })];
  const won = summary(41, runs, runs[0]);
  expect(won).toContain("Winner: attempt 1 (run/41-1)");
  expect(won).toContain("git push origin run/41-1:pi/41");
  expect(summary(41, runs, runs[0], "Pushed as pi/41: https://github.com/o/r/pull/9")).toContain(
    "Pushed as pi/41: https://github.com/o/r/pull/9",
  );
  expect(summary(41, runs, undefined)).toContain("No attempt qualifies.");
});

test("reads the issue numbers, skipping options and their values", () => {
  expect(issuesIn(["140", "141", "--attempts", "2", "--model", "x", "142", "--no-push"])).toEqual([140, 141, 142]);
  expect(issuesIn(["--dry-run"])).toEqual([]);
});

test("a PR's title is the commit message's first line, even with no blank line after it", () => {
  expect(titleOf("apps: web grocery list (#176)\n- a bullet\n  wrapped\n")).toBe("apps: web grocery list (#176)");
  expect(titleOf("apps: x (#1)\n\n- a bullet\n")).toBe("apps: x (#1)");
});

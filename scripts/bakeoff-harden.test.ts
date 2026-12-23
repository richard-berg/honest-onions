import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  baseWithoutSpecs,
  type Briefing,
  briefingProblems,
  hardenReviewPrompt,
  targetOf,
  typeErrors,
  unbriefed,
} from "./bakeoff-harden.ts";
import { type Entry, readArgs, readReview, report, winner } from "./bakeoff.ts";
import { sh } from "./builder.ts";

test("--harden takes a builder, which means nothing without it", () => {
  expect(readArgs(["--harden", "claude:a", "claude:b", "--builder", "pi:x/y"]).builder).toBe("pi:x/y");
  expect(readArgs(["--harden", "claude:a", "claude:b"]).builder).toMatch(/^pi:/);
  expect(readArgs(["claude:a", "claude:b"]).builder).toBeUndefined();
  expect(() => readArgs(["claude:a", "claude:b", "--builder", "pi:x/y"])).toThrow();
  expect(() => readArgs(["--harden", "claude:a", "claude:b", "--builder", "x"])).toThrow();
});

test("a hardener gets the issue without the brief it already has", () => {
  const body = "The spec.\r\n\r\n---\r\n\r\n## Agent brief (light)\r\nGoal: the answer.\r\n";
  expect(unbriefed(body)).toBe("The spec.\n");
  expect(unbriefed("The spec.\n\n---\n\nMore of it.\n")).toBe("The spec.\n\n---\n\nMore of it.\n");
});

test("a hardener starts from before the issue's tests were written", () => {
  const dir = mkdtempSync(join(tmpdir(), "harden-"));
  const git = (...args: string[]) => sh("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], dir);
  const commit = (path: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), path);
    git("add", "--", path);
    git("commit", "-q", "--no-verify", "-m", path);
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    const before = commit("a.txt");
    commit("specs/7/a.test.ts");
    const after = commit("b.txt");
    expect(baseWithoutSpecs(7, after, dir)).toBe(before);
    expect(baseWithoutSpecs(8, after, dir)).toBe(after);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a briefing is usable only with a brief and new tests that name their targets, and nothing else changed", () => {
  const good: Briefing = {
    issue: 7,
    brief: "## Agent brief (light)\n",
    specs: [{ path: "specs/7/a.test.ts", content: "// Target: packages/engines/test/a.test.ts\n" }],
    touched: ["brief.md", "specs/7/a.test.ts"],
    existed: () => false,
  };
  expect(briefingProblems(good)).toEqual([]);
  expect(briefingProblems({ ...good, brief: undefined })).toHaveLength(1);
  expect(briefingProblems({ ...good, brief: "Goal" })).toHaveLength(1);
  expect(briefingProblems({ ...good, specs: [] })).toHaveLength(1);
  expect(briefingProblems({ ...good, existed: () => true })[0]).toContain("already exists");
  expect(briefingProblems({ ...good, touched: ["packages/engines/src/core/x.ts"] })[0]).toContain("x.ts");
  for (const content of ["import x;\n", "// Target: scripts/a.test.ts\n", "// Target: apps/api/test/../a.test.ts\n"])
    expect(targetOf(content), content).toBeUndefined();
});

test("only type errors that a missing export can't explain are flagged", () => {
  const log = "a.ts(1,1): error TS2305: no export\nb.ts(2,2): error TS18048: possibly undefined\nok\n";
  expect(typeErrors(log)).toEqual(["b.ts(2,2): error TS18048: possibly undefined"]);
});

test("the harden report shows the briefs, and the reviewer settles two that the builder failed", () => {
  const entry: Entry = {
    passed: false,
    first: false,
    attempts: [],
    costUSD: 0.25,
    minutes: 2,
    changed: 0,
    flags: [],
    hardened: { ok: true, costUSD: 1.5, minutes: 9 },
  };
  const done = [
    {
      issue: 7,
      base: "abc",
      landedBy: "Pi",
      A: entry,
      B: { ...entry, hardened: { ok: false, costUSD: 2, minutes: 3 } },
      review: readReview(hardenReviewPrompt(7, "issue.md"), "A"),
    },
  ];
  expect(done.map(winner)).toEqual(["A"]);
  const text = report({
    models: { A: "claude:sonnet", B: "pi:a/b" },
    reviewer: "claude:opus",
    builder: "pi:x/y",
    timeoutMin: 45,
    issues: done,
    done,
  });
  expect(text).toContain("# Harden bakeoff");
  expect(text).toContain("| Briefs that passed the checks | 1 of 1 | 0 of 1 |");
  expect(text).toContain("| Briefing cost | $1.50 (list price) | $2.00 |");
  expect(text).toContain("| Cost, failed attempts included | $0.25 | $0.25 |");
});

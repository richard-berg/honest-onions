import { expect, test } from "vitest";
import {
  type Entry,
  type IssueResult,
  landings,
  mixed,
  readArgs,
  readReview,
  rejection,
  report,
  type Results,
  reviewPrompt,
  sideX,
  signTest,
  winner,
} from "./bakeoff.ts";

const entry = (passed: boolean): Entry => ({
  passed,
  first: passed,
  attempts: ["  1  row"],
  costUSD: 0.5,
  minutes: 6,
  changed: 10,
  flags: [],
});
const result = (issue: number, a: boolean, b: boolean, better?: "A" | "B" | "tie"): IssueResult => ({
  issue,
  base: "abc",
  landedBy: "Pi",
  A: entry(a),
  B: entry(b),
  review: better && { better, why: "because", bugs: { A: [], B: [{ severity: "high", what: "loses data" }] } },
});

test("takes any pairing of harnesses and models, and refuses a typo before anything runs", () => {
  for (const pair of [
    ["claude:sonnet", "pi:openrouter/deepseek/x"],
    ["claude:sonnet", "claude:opus"],
    ["pi:openrouter/deepseek/x", "pi:openrouter/z-ai/glm-5.3"],
  ])
    expect(readArgs(pair)).toMatchObject({ models: pair, count: 8, reviewer: "claude:opus" });
  expect(readArgs(["claude:a", "claude:b", "--issues", "168,395"]).issues).toEqual([168, 395]);
  expect(readArgs(["--resume", "/x"]).resume).toBe("/x");
  for (const bad of [
    ["claude:a"],
    ["claude:a", "b"],
    ["claude:a", "claude:b", "--isues", "1"],
    ["claude:a", "claude:b", "--count", "0"],
    ["claude:a", "claude:b", "--reviewer", "opus"],
    ["claude:a", "claude:b", "--resume", "/x"],
  ])
    expect(() => readArgs(bad), bad.join(" ")).toThrow();
});

test("an issue landed where its provided tests left specs/, newest first", () => {
  const log =
    "@bbb agent@x\n\nspecs/42/a.test.ts\nspecs/42/b.test.ts\n@aaa driver@x\n\nspecs/7/c.test.ts\nspecs/42/old.test.ts\n";
  expect(landings(log)).toEqual([
    { issue: 42, sha: "bbb", email: "agent@x" },
    { issue: 7, sha: "aaa", email: "driver@x" },
  ]);
});

test("a squashed landing belongs to the builder its co-author trailer names", () => {
  const log =
    "@ccc operator@example.test Pi <noreply@pi.dev>,Honest Onions agent (Pi) <agent@honestonions.org>\n\nspecs/9/a.test.ts\n@ddd operator@example.test \n\nspecs/8/a.test.ts\n";
  expect(landings(log).map((l) => l.email)).toEqual(["agent@honestonions.org", "operator@example.test"]);
});

test("the default issues are split between who built them, as far as there are", () => {
  const newest = ["Pi", "Pi", "Pi", "Pi", "the driver", "the driver"].map((landedBy, n) => ({ landedBy, n }));
  expect(mixed(newest, 4).map((i) => i.n)).toEqual([0, 1, 4, 5]);
  expect(mixed(newest.slice(0, 5), 4).map((i) => i.n)).toEqual([0, 1, 2, 4]);
  expect(mixed(newest, 1).map((i) => i.n)).toEqual([0]);
});

test("the review's X and Y turn back into the right sides, whichever was X", () => {
  const text =
    'Notes\n```json\n{"better": "X", "why": "w", "X": [], "Y": [{"severity": "low", "what": "y bug"}]}\n```\n';
  expect(readReview(text, "A")).toEqual({
    better: "A",
    why: "w",
    bugs: { A: [], B: [{ severity: "low", what: "y bug" }] },
  });
  expect(readReview(text, "B")).toMatchObject({ better: "B", bugs: { A: [{ what: "y bug" }], B: [] } });
  expect([0, 1, 2].map(sideX)).toEqual(["A", "B", "A"]);
  for (const bad of ["no block", "```json\n{}\n```", '```json\n{"better":"Z","X":[],"Y":[]}\n```'])
    expect(readReview(bad, "A"), bad).toBeUndefined();
  // The prompt's own example parses, so what it asks for is what is read.
  expect(readReview(reviewPrompt(1, "b.md"), "A")).toMatchObject({ better: "A" });
});

test("the only build that passes wins; two that pass are up to the reviewer", () => {
  expect(winner(result(1, true, false))).toBe("A");
  expect(winner(result(1, false, true, "A"))).toBe("B");
  expect(winner(result(1, false, false))).toBe("tie");
  expect(winner(result(1, true, true, "B"))).toBe("B");
  expect(winner(result(1, true, true))).toBeUndefined();
});

test("a build that edits a provided test or an unnamed golden file is rejected; other flags aren't", () => {
  expect(rejection([{ ok: false, what: "specs/1/a.test.ts → x was edited while moving (R090)" }])).toContain("edited");
  expect(rejection([{ ok: false, what: "golden M fixtures/x.json: NOT named" }])).toContain("NOT named");
  expect(
    rejection([
      { ok: false, what: "M a.ts: not named in the brief" },
      { ok: true, what: "specs/1/a moved" },
    ]),
  ).toBe("");
});

test("the sign test", () => {
  expect(signTest(8, 0)).toBeCloseTo(0.0078, 4);
  expect(signTest(7, 1)).toBeCloseTo(0.0703, 4);
  expect(signTest(4, 4)).toBe(1);
  expect(signTest(0, 0)).toBe(1);
});

test("the report counts wins, and says when the split could be chance", () => {
  const r = (done: IssueResult[], models = { A: "claude:sonnet", B: "pi:x/y" }): Results => ({
    models,
    reviewer: "claude:opus",
    timeoutMin: 45,
    issues: done.map(({ issue, base, landedBy }) => ({ issue, base, landedBy })),
    done,
  });
  const close = report(r([result(1, true, true, "A"), result(2, true, false), result(3, true, true)]));
  expect(close).toContain("| Issues won | 2 | 0 |");
  expect(close).toContain("| Bugs found in review (high / medium / low) | 0 / 0 / 0 | 1 / 0 / 0 |");
  expect(close).toContain("No usable review: 1.");
  expect(close).toContain("Not a clear result");
  expect(close).toContain("$1.50 (list price) | $1.50 |");
  expect(close).toContain("may favor that side");
  const clear = report(
    r(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => result(n, true, false)),
      { A: "pi:a/b", B: "pi:c/d" },
    ),
  );
  expect(clear).not.toContain("Not a clear result");
  expect(clear).not.toContain("may favor that side");
});

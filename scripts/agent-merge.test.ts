import { expect, test } from "vitest";
import {
  branchIssue,
  builderOf,
  ciState,
  countBuilds,
  holds,
  mergeArgs,
  REVIEW_EVERY,
  reviewDue,
  verdict,
} from "./agent-merge.ts";
import { commitIdentity } from "./identity.ts";

test("only a builder's pi/<n> branch is an agent PR", () => {
  expect(branchIssue("pi/41")).toBe(41);
  expect(branchIssue("pi/41-old")).toBeUndefined();
  expect(branchIssue("run/41-1")).toBeUndefined();
  expect(branchIssue("main")).toBeUndefined();
});

test("CI is green only when every check finished and passed", () => {
  expect(ciState([])).toBe("none");
  expect(
    ciState([
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "COMPLETED", conclusion: "SKIPPED" },
    ]),
  ).toBe("green");
  expect(ciState([{ status: "IN_PROGRESS", conclusion: null }])).toBe("pending");
  expect(ciState([{ state: "PENDING" }])).toBe("pending");
  expect(
    ciState([
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "COMPLETED", conclusion: "FAILURE" },
    ]),
  ).toBe("red");
});

test("a spec adaptation note and CI lines don't hold a PR; any other flag does", () => {
  expect(holds({ ok: false, what: 'message has "Spec adaptations:": each one is a brief gap' })).toBe(false);
  expect(holds({ ok: false, what: "CI CI run 1: in_progress " })).toBe(false);
  expect(holds({ ok: false, what: "M packages/engines/src/cli.ts: not named in the brief" })).toBe(true);
  expect(holds({ ok: true, what: "title ends with (#41)" })).toBe(false);
});

test("merges a green, mergeable PR with no holding flags; holds anything else, saying why", () => {
  const flag = { ok: false, what: "golden M fixtures/recipes/pasta.json: NOT named" };
  expect(verdict("green", "MERGEABLE", [])).toEqual({ merge: true, why: "green, and matches its brief" });
  expect(verdict("green", "UNKNOWN", []).merge).toBe(true);
  expect(verdict("pending", "MERGEABLE", [])).toEqual({ merge: false, why: "CI is pending" });
  expect(verdict("green", "CONFLICTING", []).merge).toBe(false);
  expect(verdict("green", "MERGEABLE", [flag])).toEqual({ merge: false, why: "1 flag(s) from review-check" });
});

test("a review is due at the cadence, from the last review or the start", () => {
  expect(reviewDue(REVIEW_EVERY - 1, "abc123")).toBe("");
  expect(reviewDue(REVIEW_EVERY, "abc123")).toBe("abc123");
  expect(reviewDue(REVIEW_EVERY + 5, "")).toBe("start");
});

const OPERATOR = "operator@example.test";
const squashed = (who: string) =>
  `scale: rounding (#41)\n\n- rounds\n\nCo-authored-by: Pi <noreply@pi.dev>\n\n---------\n\nCo-authored-by: ${who}\nCo-authored-by: Pi <noreply@pi.dev>\n`;

test("a build is known by its author, or once squashed by its co-author trailer", () => {
  expect(builderOf("driver@honestonions.org", "x")).toBe("driver@honestonions.org");
  expect(builderOf(OPERATOR, squashed("Honest Onions agent (Pi) <agent@honestonions.org>"))).toBe(
    "agent@honestonions.org",
  );
  // Each harness and model has its own address (scripts/identity.ts).
  for (const { name, email } of [
    commitIdentity("pi", undefined, "agent"),
    commitIdentity("claude", "opus", "driver"),
  ]) {
    expect(builderOf(email, "x")).toBe(email);
    expect(builderOf(OPERATOR, squashed(`${name} <${email}>`))).toBe(email);
  }
  expect(builderOf("driver@users.noreply.github.com", "x")).toBe("driver@users.noreply.github.com");
  expect(builderOf("x@nothonestonions.org", "x")).toBeUndefined();
  expect(builderOf(OPERATOR, "x\n\nCo-authored-by: Claude <noreply@anthropic.com>\n")).toBeUndefined();
  expect(builderOf(OPERATOR, "mentions agent@honestonions.org in prose")).toBeUndefined();
});

test("the cadence counts rebased and squashed builds, once each, and nobody else's commits", () => {
  const log = [
    "agent@honestonions.org\nrebased (#1)\n",
    `${OPERATOR}\n${squashed("Honest Onions driver (Claude) <driver@honestonions.org>")}`,
    `${OPERATOR}\nby hand\n`,
  ].join("\0");
  expect(countBuilds(log)).toBe(2);
  expect(countBuilds("")).toBe(0);
});

test("a merge squashes, and keeps the title ending in the issue's number", () => {
  expect(mergeArgs({ number: 460, title: "scale: rounding (#41)" })).toEqual([
    "pr",
    "merge",
    "460",
    "--squash",
    "--subject",
    "scale: rounding (#41)",
    "--delete-branch",
  ]);
});

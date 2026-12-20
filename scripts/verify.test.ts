import { expect, test } from "vitest";
import { fingerprint, goldenChanges, runSteps, trim } from "./verify.ts";

test("keeps short output whole", () => {
  expect(trim("a\nb\nc\n", 2)).toBe("a\nb\nc");
});

test("keeps both ends of long output and says how much it cut", () => {
  const output = Array.from({ length: 10 }, (_, i) => String(i)).join("\n");
  expect(trim(output, 2).split("\n")).toEqual([
    "0",
    "1",
    "… 6 lines cut; rerun the step shown above to see them …",
    "8",
    "9",
  ]);
});

test("golden files are fixtures, reference data, and existing tests; new tests and source aren't", () => {
  expect(
    goldenChanges([
      { status: "M", file: "fixtures/recipes/menu.json" },
      { status: "M", file: "packages/reference-data/equipment-types.json" },
      { status: "M", file: "packages/engines/test/schedule.test.ts" },
      { status: "D", file: "packages/engines/test/lint.test.ts" },
      { status: "A", file: "packages/engines/test/new.test.ts" },
      { status: "?", file: "packages/engines/test/untracked.test.ts" },
      { status: "M", file: "packages/engines/src/core/expand.ts" },
    ]),
  ).toEqual([
    "M fixtures/recipes/menu.json",
    "M packages/reference-data/equipment-types.json",
    "M packages/engines/test/schedule.test.ts",
    "D packages/engines/test/lint.test.ts",
  ]);
});

test("runs steps at once and reports them in their own order, with a failure's output", async () => {
  const slow = `node -e "setTimeout(() => console.log('slow done'), 300)"`;
  const failing = `node -e "console.error('broken'); process.exit(2)"`;
  const started = Date.now();
  const results = await runSteps([
    ["slow", slow],
    ["slow too", slow],
    ["failing", failing],
  ]);
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(results.map((r) => [r.name, r.ok])).toEqual([
    ["slow", true],
    ["slow too", true],
    ["failing", false],
  ]);
  expect(results[0]?.output).toContain("slow done");
  expect(results[2]?.output).toContain("broken");
});

test("a step that hangs is stopped and says so", async () => {
  const [result] = await runSteps([["hangs", `node -e "setInterval(() => {}, 1000)"`]], 500);
  expect(result?.ok).toBe(false);
  expect(result?.output).toMatch(/^Timed out after/);
});

test("the fingerprint changes when any part does, including where one part ends", () => {
  expect(fingerprint(["a", "b"])).toBe(fingerprint(["a", "b"]));
  expect(fingerprint(["a", "b"])).not.toBe(fingerprint(["a", "c"]));
  expect(fingerprint(["ab", ""])).not.toBe(fingerprint(["a", "b"]));
});

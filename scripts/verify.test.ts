import { expect, test } from "vitest";
import { goldenChanges, trim } from "./verify.ts";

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

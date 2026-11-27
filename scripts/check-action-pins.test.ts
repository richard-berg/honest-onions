import { expect, test } from "vitest";
import { findUnpinned } from "./check-action-pins.ts";

test("flags actions not pinned to a full commit SHA, and allows local ones", () => {
  const yaml = [
    "steps:",
    "  - uses: actions/checkout@v7",
    "  - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0",
    "  - uses: ./.github/actions/setup",
    "    uses: 'pnpm/action-setup@main'",
  ].join("\n");
  expect(findUnpinned(yaml)).toEqual([
    { line: 2, ref: "actions/checkout@v7" },
    { line: 5, ref: "pnpm/action-setup@main" },
  ]);
});

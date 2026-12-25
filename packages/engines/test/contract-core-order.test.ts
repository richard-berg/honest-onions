import { expect, it } from "vitest";
import { compareCodeUnits } from "../src/core/index.ts";

it("compareCodeUnits orders names by UTF-16 code units after a shared prefix", () => {
  const redApple = "fruit-\u{1F34E}";
  const greenApple = "fruit-\u{1F34F}";
  const fullwidthA = "fruit-\uFF21";

  // Both apples start with D83C, before FF21. Their low surrogates are DF4E and DF4F.
  expect([greenApple, fullwidthA, redApple].sort(compareCodeUnits)).toEqual([
    "fruit-\u{1F34E}",
    "fruit-\u{1F34F}",
    "fruit-\uFF21",
  ]);
  expect(compareCodeUnits(redApple, greenApple)).toBeLessThan(0);
  expect(compareCodeUnits(redApple, fullwidthA)).toBeLessThan(0);
  expect(compareCodeUnits(fullwidthA, redApple)).toBeGreaterThan(0);
});

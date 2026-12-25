import { expect, it } from "vitest";
import { setting } from "../src/schedule/index.ts";

it.each([
  { input: "375 [degF]", expected: "375 °F" },
  { input: "90 Cel", expected: "90 °C" },
  { input: "broil", expected: "broil" },
])('displays the equipment setting "$input" as "$expected"', ({ input, expected }) => {
  expect(setting(input)).toBe(expected);
});

import { describe, expect, it } from "vitest";
import { compareCodeUnits } from "../src/core/index.ts";

describe("compareCodeUnits: the same order on every host", () => {
  it("sorts by code unit: capitals first, a hyphen before letters, aa before b", () => {
    expect(["zebra", "aardvark", "apple-pie", "Apple", "applesauce", "b"].sort(compareCodeUnits)).toEqual([
      "Apple",
      "aardvark",
      "apple-pie",
      "applesauce",
      "b",
      "zebra",
    ]);
  });

  it("is a total order: equal strings compare 0, and swapping the arguments flips the sign", () => {
    expect(compareCodeUnits("milk", "milk")).toBe(0);
    expect(compareCodeUnits("egg", "milk")).toBe(-1);
    expect(compareCodeUnits("milk", "egg")).toBe(1);
  });
});

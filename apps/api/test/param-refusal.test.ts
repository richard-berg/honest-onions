// Target: apps/api/test/param-refusal.test.ts
import { Implementation } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { paramFits } from "../src/routes/library.ts";

const impl = Implementation.parse({
  id: "brine",
  produces: [{ port: "out", product: "water" }],
  params: {
    pies: { kind: "scale", default: "1 {pie}" },
    flour: { kind: "quantity", default: "100 g" },
    doneness: { kind: "state", default: "firm" },
  },
  nodes: [{ id: "water", kind: "input", product: "water", qty: "1 g" }],
  outputs: { out: { from: "water" } },
});

describe("the params the API takes (it answers 422 for the rest)", () => {
  test.each([
    ["pies", "2 {pie}"],
    ["flour", "1 kg"],
    ["doneness", "soft"],
  ])("takes %s=%s", (name, value) => {
    expect(paramFits(impl, name, value)).toBe(true);
  });

  test.each([
    ["pies", "0 {pie}"],
    ["flour", "0 g"],
    ["pies", "2 [cup_us]"],
    ["flour", "2 {pie}"],
    ["salt", "2 g"],
    ["flour", "lots"],
  ])("refuses %s=%s", (name, value) => {
    expect(paramFits(impl, name, value)).toBe(false);
  });
});

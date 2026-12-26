import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, graphIssues } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";

describe("equivalent-mismatch", () => {
  it.each(["1 [cup_us] per {guest}", "$amount"])("does not compare %s with a fixed equivalent", (qty) => {
    const impl = Implementation.parse({
      id: "serve-water",
      produces: [{ port: "out", product: "water" }],
      params: {
        guests: { kind: "scale", default: "4 {guest}" },
        amount: { kind: "quantity", default: "1 [cup_us]" },
      },
      nodes: [{ id: "water", kind: "input", product: "water", qty, equivalent: { qty: "~500 mL" } }],
      outputs: { out: { from: "water" } },
    });

    expect(graphIssues(impl)).toEqual([]);
    expect(lintImplementation(impl, buildLibrary([]))).toEqual([]);
  });
});

// Target: packages/engines/test/bad-default.test.ts
import { FORMAT, Implementation } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { buildLibrary, graphIssues } from "../src/core/index.ts";

const impl = (kind: "scale" | "quantity" | "state", value: string) =>
  Implementation.parse({
    id: "soup",
    produces: [{ port: "out", product: "soup" }],
    params: { pots: { kind, default: value } },
    nodes: [{ id: "water", kind: "input", product: "water", qty: "1 g" }],
    outputs: { out: { from: "water" } },
  });

describe("a param default that isn't a quantity", () => {
  test.each(["scale", "quantity"] as const)("is a graph issue for a %s param, not a throw", (kind) => {
    const issues = graphIssues(impl(kind, "lots"));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("pots");
  });

  test("a state param takes any word", () => {
    expect(graphIssues(impl("state", "lots"))).toEqual([]);
  });

  test("building a library doesn't throw", () => {
    expect(() => buildLibrary([{ format: FORMAT, implementations: [impl("scale", "lots")] }])).not.toThrow();
  });
});

import { type ControlEdge, Implementation } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { graphIssues } from "../src/core/index.ts";

function controlIssues(edge: ControlEdge) {
  const impl = Implementation.parse({
    id: "toast",
    params: {},
    produces: [{ port: "out", product: "toast" }],
    nodes: [
      { id: "bread", kind: "input", product: "bread" },
      { id: "preheat", kind: "op", technique: "preheat", text: "Preheat the oven." },
      { id: "bake", kind: "op", technique: "bake", text: "Bake the bread.", in: ["bread"], control: [edge] },
    ],
    outputs: { out: { from: "bake" } },
  });
  return graphIssues(impl);
}

describe("start-when control edges", () => {
  it.each(["2 g", "2", "1 min + 2 g"])("reports a non-duration offset of %s on the consuming op", (offset) => {
    expect(controlIssues({ type: "start-when", from: "preheat", offset })).toEqual([
      `toast/bake: start-when offset ${offset} is not a duration`,
    ]);
  });

  it.each(["10 min", "1 min + 30 s"])("accepts a time offset of %s", (offset) => {
    expect(controlIssues({ type: "start-when", from: "preheat", offset })).toEqual([]);
  });

  it("allows the ops to start together with no offset", () => {
    expect(controlIssues({ type: "start-when", from: "preheat" })).toEqual([]);
  });

  it("reports an unknown target even with a valid offset", () => {
    expect(controlIssues({ type: "start-when", from: "missing", offset: "10 min" })).toEqual([
      'toast/bake: unknown dependency "missing"',
      'toast/bake: unknown control edge target "missing"',
    ]);
  });

  it("reports a non-op target alongside an invalid offset", () => {
    expect(controlIssues({ type: "start-when", from: "bread", offset: "2 g" })).toEqual([
      'toast/bake: control edge target "bread" is not an op',
      "toast/bake: start-when offset 2 g is not a duration",
    ]);
  });
});

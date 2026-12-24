import { Implementation } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { graphIssues } from "../src/core/index.ts";

function additionIssues(at: string, duration: string) {
  const impl = Implementation.parse({
    id: "soup",
    params: {},
    produces: [{ port: "out", product: "soup" }],
    nodes: [
      { id: "broth", kind: "input", product: "broth" },
      { id: "salt", kind: "input", product: "salt" },
      {
        id: "blend",
        kind: "op",
        technique: "blend",
        text: "Blend the soup.",
        in: ["broth", { from: "salt", interject: { at } }],
        time: { attention: "active", duration },
      },
    ],
    outputs: { out: { from: "blend" } },
  });
  return graphIssues(impl);
}

describe("fractional interjection times", () => {
  it.each(["3/10 s", "1/5-3/10 s"])("accepts a compound time exactly at the end of %s", (duration) => {
    expect(additionIssues("1/10 s + 1/5 s", duration)).toEqual([]);
  });

  it("accepts an addition before the step ends", () => {
    expect(additionIssues("29/100 s", "3/10 s")).toEqual([]);
  });

  it.each(["31/100 s", "3/10 s + 1/100000000000000000 s"])("rejects an addition past the end at %s", (at) => {
    expect(additionIssues(at, "3/10 s")).toEqual([`soup/blend: interject at ${at} is past the step's 3/10 s`]);
  });

  it("allows an addition beyond the minimum of an open-ended step", () => {
    expect(additionIssues("31/100 s", ">=3/10 s")).toEqual([]);
  });
});

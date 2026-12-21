import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";

const lib = buildLibrary([]);
const op = (id: string, extra: object = {}) => ({ id, kind: "op", technique: "x", text: id, ...extra });
const timed = { time: { attention: "passive", duration: "1 min" } };

const rules = (nodes: unknown[]) =>
  lintImplementation(
    Implementation.parse({
      id: "t",
      produces: [{ port: "out", product: "p" }],
      params: {},
      nodes,
      outputs: { out: { from: "last" } },
    }),
    lib,
  ).map((s) => `${s.rule} ${s.at}`);

describe("oven-temperature-missing", () => {
  it("flags an oven no step sets, once", () => {
    const nodes = [op("bake", { ...timed, uses: ["oven"] }), op("last", { ...timed, uses: ["oven"], in: ["bake"] })];
    expect(rules(nodes)).toEqual(["oven-temperature-missing t/bake"]);
  });

  it("is quiet when any step sets it", () => {
    const nodes = [
      op("preheat", { ...timed, uses: ["oven"], settings: { oven: "400 [degF]" } }),
      op("last", { ...timed, uses: ["oven"], after: ["preheat"] }),
    ];
    expect(rules(nodes)).toEqual([]);
  });

  it("is quiet when a preheat step sets it with effects", () => {
    // The review of #38's build: a preheat op's `effects` is the usual way to set the oven.
    const nodes = [
      op("preheat", { ...timed, uses: ["oven"], effects: { oven: "400 [degF]" } }),
      op("last", { ...timed, uses: ["oven"], after: ["preheat"] }),
    ];
    expect(rules(nodes)).toEqual([]);
  });
});

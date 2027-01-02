import { equipmentId, productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";

const lib = buildLibrary([]);
const op = (id: string, extra: object = {}) => ({ id, kind: "op", technique: techniqueId("x"), text: id, ...extra });
const timed = { time: { attention: "passive", duration: "1 min" } };

const oven = { type: equipmentId("oven") };
const bowl = { type: equipmentId("bowl") };
const rules = (nodes: unknown[], equipment: object = { oven }) =>
  lintImplementation(
    Implementation.parse({
      id: "t",
      produces: [{ port: "out", product: productId("p") }],
      params: {},
      equipment,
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

  it.each([oven, { choice: [bowl, oven] }])("recognizes a named slot that can use the oven", (slot) => {
    const equipment = { main_oven: slot };
    const bake = op("last", { ...timed, uses: ["main_oven"] });
    expect(rules([bake], equipment)).toEqual(["oven-temperature-missing t/last"]);
    const heat = op("preheat", { ...timed, uses: ["main_oven"], effects: { main_oven: "400 [degF]" } });
    expect(rules([heat, { ...bake, after: ["preheat"] }], equipment)).toEqual([]);
  });

  it("ignores a non-oven slot named oven", () => {
    expect(rules([op("last", { ...timed, uses: ["oven"] })], { oven: bowl })).toEqual([]);
  });

  it("checks each oven against its own settings", () => {
    const nodes = [
      op("bake", { ...timed, uses: ["oven"], settings: { oven: "400 [degF]" } }),
      op("last", { ...timed, uses: ["second"], in: ["bake"] }),
    ];
    expect(rules(nodes, { oven, second: oven })).toEqual(["oven-temperature-missing t/last"]);
  });

  it("is quiet when any step sets it", () => {
    const nodes = [
      op("preheat", { ...timed, uses: ["oven"], settings: { oven: "400 [degF]" } }),
      op("last", { ...timed, uses: ["oven"], after: ["preheat"] }),
    ];
    expect(rules(nodes)).toEqual([]);
  });

  it("is quiet when a preheat step sets it with effects", () => {
    // A preheat op's `effects` is the usual way to set the oven.
    const nodes = [
      op("preheat", { ...timed, uses: ["oven"], effects: { oven: "400 [degF]" } }),
      op("last", { ...timed, uses: ["oven"], after: ["preheat"] }),
    ];
    expect(rules(nodes)).toEqual([]);
  });
});

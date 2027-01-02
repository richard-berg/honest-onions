// Target: packages/engines/test/control-edges.test.ts
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  Implementation,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { type Library, buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Timeline, schedule, validateTimeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);
const equipment = { kitchen, registry };

const M = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;
/** The issues about control edges: the placeholder before #28, and a missed edge. */
const control = (tl: Timeline) => tl.issues.filter((i) => /control edges|should start|should finish/.test(i));
const timeline = (l: Library, id: string) => schedule(expand(l, id), l, { equipment });

/** The fixtures, with the jollof's start-when given an offset. */
const jollofOffset = (offset: string) =>
  buildLibrary(
    bundles.map((b) => ({
      ...b,
      implementations: b.implementations.map((impl) =>
        impl.id !== "jollof-chicken-thighs"
          ? impl
          : {
              ...impl,
              nodes: impl.nodes.map((n) =>
                n.id === "salt_chicken" && n.kind === "op"
                  ? { ...n, control: [{ type: "start-when" as const, from: "bake_rice", offset }] }
                  : n,
              ),
            },
      ),
    })),
  );

/** Two ops where `b` takes `a`'s output, so `b` can neither start with `a` nor finish with it. */
function clash(control: unknown) {
  const op = (id: string, extra: object) => ({ id, kind: "op", technique: techniqueId("simmer"), text: id, ...extra });
  const impl = Implementation.parse({
    id: "clash",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    nodes: [
      op("a", { time: { attention: "passive", duration: "10 min" } }),
      op("b", { in: ["a"], control: [control], time: { attention: "active", duration: "5 min" } }),
    ],
    outputs: { out: { from: "b" } },
  });
  const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
  return schedule(expand(l, "clash"), l, { equipment });
}

describe("control edges in the timeline (#28)", () => {
  it("jollof: the chicken is salted when the rice goes into the oven, and roasts to finish with the rice", () => {
    const tl = timeline(lib, "jollof-chicken-thighs");
    expect(task(tl, "salt_chicken").start).toBe(task(tl, "bake_rice").start);
    expect(task(tl, "roast_chicken").end).toBe(task(tl, "bake_rice").end);
    expect(control(tl)).toEqual([]);
  });

  it("jollof: searing and basting fit between the salting and the roast, in order", () => {
    const tl = timeline(lib, "jollof-chicken-thighs");
    expect(task(tl, "sear_chicken").start).toBeGreaterThanOrEqual(task(tl, "salt_chicken").end);
    expect(task(tl, "baste_chicken").start).toBeGreaterThanOrEqual(task(tl, "sear_chicken").end);
    expect(task(tl, "roast_chicken").start).toBeGreaterThanOrEqual(task(tl, "baste_chicken").end);
  });

  it("a start-when offset starts the op that long after the other starts", () => {
    const tl = timeline(jollofOffset("10 min"), "jollof-chicken-thighs");
    expect(task(tl, "salt_chicken").start).toBe(task(tl, "bake_rice").start + 10 * M);
    expect(control(tl)).toEqual([]);
  });

  it("marshmallows: the molds are made while the ice cream churns, starting when it starts", () => {
    const tl = timeline(lib, "meringue-ice-cream-marshmallows-wd50");
    expect(task(tl, "molds").start).toBe(task(tl, "churn").start);
    expect(control(tl)).toEqual([]);
  });

  it("corn stock: the kernels are cut while the husks bake, starting when they go in", () => {
    const tl = timeline(lib, "stock-corn-toasted-mcah");
    expect(task(tl, "cut").start).toBe(task(tl, "toast").start);
    expect(control(tl)).toEqual([]);
  });

  it("an op that takes the other's output can't finish with it: the data edge wins, and the miss is an issue", () => {
    const tl = clash({ type: "finish-together", with: "a" });
    expect(task(tl, "b").start).toBe(task(tl, "a").end);
    expect(control(tl)).toEqual(["b: should finish together with a, but ends 5 min later"]);
  });

  it("an op that takes the other's output can't start with it: the data edge wins, and the miss is an issue", () => {
    const tl = clash({ type: "start-when", from: "a" });
    expect(task(tl, "b").start).toBe(task(tl, "a").end);
    expect(control(tl)).toEqual(["b: should start when a starts, but starts 10 min later"]);
  });

  it("validates a hand-edited timeline that breaks a control edge", () => {
    const exp = expand(lib, "jollof-chicken-thighs");
    const tl = schedule(exp, lib, { equipment });
    const shifted: Timeline = {
      ...tl,
      tasks: tl.tasks.map((t) =>
        t.node === "salt_chicken" ? { ...t, start: t.start + 5 * M, end: t.end + 5 * M } : t,
      ),
    };
    expect(validateTimeline(exp, lib, tl, { equipment }).filter((i) => /should/.test(i))).toEqual([]);
    expect(validateTimeline(exp, lib, shifted, { equipment }).filter((i) => /should/.test(i))).toEqual([
      "salt_chicken: should start when bake_rice starts, but starts 5 min later",
    ]);
  });
});

describe("control edges: a miss in either direction (#28 review)", () => {
  it("says how much earlier, without a sign, when the cook can't start both at once", () => {
    const op = (id: string, extra: object) => ({
      id,
      kind: "op",
      technique: techniqueId("simmer"),
      text: id,
      ...extra,
    });
    const impl = Implementation.parse({
      id: "both-hands",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      nodes: [
        op("a", { time: { attention: "active", duration: "10 min" } }),
        op("b", {
          control: [{ type: "start-when", from: "a" }],
          time: { attention: "active", duration: "10 min" },
        }),
        op("c", { in: ["a", "b"], time: { attention: "active", duration: "1 min" } }),
      ],
      outputs: { out: { from: "c" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
    expect(control(timeline(l, "both-hands"))).toEqual(["b: should start when a starts, but starts 10 min earlier"]);
  });
});

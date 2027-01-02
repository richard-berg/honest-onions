// Target: packages/engines/test/replan-slot.test.ts
// replan() moves a blocked step to the first slot where the cook and equipment are free (#488).
import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Bundle } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { replan, schedule } from "../src/schedule/index.ts";
import type { StationData, Task, Timeline } from "../src/schedule/index.ts";

const input = (id: string) => ({ id, kind: "input", product: productId("water"), qty: "1" });
const op = (id: string, technique: string, from: readonly string[], attention: string, duration: string) => ({
  id,
  kind: "op",
  technique: techniqueId(technique),
  in: from,
  text: "Work.",
  time: { attention, duration },
});

function recipe(nodes: readonly unknown[]) {
  const bundle = Bundle.parse({
    format: "recipe-graph/2.0",
    implementations: [
      {
        id: "slots",
        produces: [{ port: "out", product: productId("water") }],
        params: {},
        nodes,
        outputs: { out: { from: "join" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);
  return { lib, exp: expand(lib, "slots") };
}

const find = (tl: Timeline, node: string): Task => {
  const task = tl.tasks.find((t) => t.node === node);
  if (task === undefined) throw new Error(`no task ${node}`);
  return task;
};
const MIN = 60;

describe("replan: a blocked step takes the first free slot (#488)", () => {
  // A 3 h hands-off bake and two independent 30 min chopping steps, joined.
  const bake = recipe([
    input("a"),
    input("b"),
    input("c"),
    op("bake", "bake", ["a"], "passive", "3 h"),
    op("chop-one", "chop", ["b"], "active", "30 min"),
    op("chop-two", "chop", ["c"], "active", "30 min"),
    op("join", "stir", ["bake", "chop-one", "chop-two"], "active", "5 min"),
  ]);
  const plan = schedule(bake.exp, bake.lib);
  const [first, second] = [find(plan, "chop-one"), find(plan, "chop-two")].sort((x, y) => x.start - y.start);

  it("does not wait for a hands-off step that blocks nothing", () => {
    if (first === undefined || second === undefined) throw new Error("two chops");
    const baking = find(plan, "bake");
    // The bake started 20 min late, and the first chop started 20 min late and is still running.
    const running = [
      { node: "bake", start: baking.start + 20 * MIN },
      { node: first.node, start: first.start + 20 * MIN },
    ];
    const now = first.start + 20 * MIN;
    const late = replan(bake.exp, bake.lib, plan, { now, done: [], running });
    expect(find(late, second.node).start).toBe(first.end + 20 * MIN);
    expect(find(late, "join").end).toBe(20 * MIN);
  });

  it("an on-time replan moves nothing", () => {
    const tl = replan(bake.exp, bake.lib, plan, { now: -100_000, done: [], running: [] });
    expect(tl.tasks.map((t) => [t.node, t.start, t.end])).toEqual(plan.tasks.map((t) => [t.node, t.start, t.end]));
  });

  it.each(["passive", "active"])("a tethered step isn't blocked by its own additions (%s)", (attention) => {
    const stations: StationData = {
      stations: [],
      move: "~30 s",
      wash: "~30 s",
      rawProducts: [],
      tetheredTechniques: [techniqueId("deep-fry")],
    };
    const fry = recipe([
      input("a"),
      input("b"),
      {
        ...op("fry", "deep-fry", ["a"], attention, "20 min"),
        in: ["a", { from: "b", interject: { at: "5 min" } }],
      },
      // Something else runs all along: only then does a blocked step look for a later slot.
      op("bake", "bake", ["a"], "passive", "3 h"),
      op("join", "stir", ["fry", "bake"], "active", "5 min"),
    ]);
    const planned = schedule(fry.exp, fry.lib, { stations });
    const tl = replan(fry.exp, fry.lib, planned, { now: -100_000, done: [], running: [] }, { stations });
    expect(tl.tasks.map((t) => [t.node, t.start, t.end])).toEqual(planned.tasks.map((t) => [t.node, t.start, t.end]));
    expect(tl.issues).toEqual(planned.issues);
  });

  it("a moved tethered step waits until the cook is free to stay with it", () => {
    const stations: StationData = {
      stations: [],
      move: "~30 s",
      wash: "~30 s",
      rawProducts: [],
      tetheredTechniques: [techniqueId("deep-fry")],
    };
    const fry = recipe([
      input("a"),
      input("b"),
      op("chop", "chop", ["a"], "active", "30 min"),
      op("fry", "deep-fry", ["b"], "passive", "10 min"),
      op("join", "stir", ["chop", "fry"], "active", "5 min"),
    ]);
    const planned = schedule(fry.exp, fry.lib, { stations });
    const chop = find(planned, "chop");
    const frying = find(planned, "fry");
    // The chop started late and is still running across the whole of the fry's planned time.
    const start = frying.start;
    const late = replan(
      fry.exp,
      fry.lib,
      planned,
      { now: start, done: [], running: [{ node: "chop", start }] },
      { stations },
    );
    expect(find(late, "fry").start).toBeGreaterThanOrEqual(start + (chop.end - chop.start));
    expect(late.issues.filter((i) => i.includes("keeps them"))).toEqual([]);
  });
});

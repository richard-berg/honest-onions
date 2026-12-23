import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { type Timeline, type Window, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

const H = 3600;
const step = (technique: string, attention: string, duration: string) => ({
  technique,
  text: technique,
  time: { attention, duration },
});
const active = (id: string, extra: object = {}) => ({
  id,
  kind: "op",
  technique: "mix",
  text: id,
  time: { attention: "active", duration: "10 min" },
  ...extra,
});

/** `make` (10 min), stored in the fridge, then `finish` (10 min). */
const build = (entry: object) => {
  const impl = Implementation.parse({
    id: "stored",
    produces: [{ port: "out", product: "water" }],
    params: {},
    equipment: {},
    nodes: [
      active("make", { storage: [{ condition: "fridge", max: "3 d", ...entry }] }),
      active("finish", { in: ["make"] }),
    ],
    outputs: { out: { from: "finish" } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/1.0", implementations: [impl] }]);
  return { exp: expand(lib, "stored"), lib };
};
/** An early window of `early` seconds that ends 20 hours ahead, then a last one of `late` seconds. */
const windows = (early: number, late = 600): Window[] => [
  [-20 * H - early, -20 * H],
  [-late, 0],
];
const by = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;

describe("schedule: storage steps are placed like any other step (#383)", () => {
  it("makes the output early enough that a passive enter step ends before the cook leaves", () => {
    const { exp, lib } = build({ enter: step("chill", "passive", "1 h") });
    const available = windows(2 * H);
    const tl = schedule(exp, lib, { available });
    expect(tl.issues).toEqual([]);
    expect(by(tl, "make").stored).toBe("fridge");
    expect(by(tl, "make:enter")).toMatchObject({ start: by(tl, "make").end, load: 0, inferred: true });
    expect(by(tl, "make:enter").end).toBeLessThanOrEqual(-20 * H);
    expect(validateTimeline(exp, lib, tl, { available })).toEqual([]);
  });

  it("keeps an active enter step inside the window, and counts it in the span", () => {
    const { exp, lib } = build({ enter: step("chill", "active", "30 min") });
    const tl = schedule(exp, lib, { available: windows(H) });
    expect(tl.issues).toEqual([]);
    expect(by(tl, "make:enter")).toMatchObject({ load: 100, resources: ["cook"] });
    expect(by(tl, "make:enter").end).toBeLessThanOrEqual(-20 * H);
    expect(tl.goals.S).toBe(-by(tl, "make").start);
  });

  it("makes room for an exit step before the consumer in the last window", () => {
    const { exp, lib } = build({ exit: step("warm", "active", "5 min") });
    const available = windows(H, 900);
    const tl = schedule(exp, lib, { available });
    expect(tl.issues).toEqual([]);
    expect(by(tl, "make:exit")).toMatchObject({ end: by(tl, "finish").start, load: 100 });
    expect(by(tl, "make:exit").start).toBeGreaterThanOrEqual(-900);
  });

  it("replans with the consumer still after the exit step", () => {
    const { exp, lib } = build({ exit: step("warm", "active", "5 min") });
    const available = windows(H, 900);
    const tl = schedule(exp, lib, { available });
    const late = by(tl, "make:exit").start + 300;
    const next = replan(exp, lib, tl, { now: late, done: [], running: [] }, { available });
    expect(by(next, "finish").start).toBeGreaterThanOrEqual(by(next, "make:exit").end);
  });
});

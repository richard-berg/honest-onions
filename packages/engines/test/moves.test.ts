// Target: packages/engines/test/moves.test.ts
// Moving between stations (#395): an inferred task between two hands-on steps at different stations.
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { renderTimeline, replan, schedule, validateTimeline } from "../src/schedule/index.ts";
import type { StationData, Timeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);

function stations(move = "~30 s"): StationData {
  const doc = read(join(import.meta.dirname, "../../reference-data/stations.json")) as {
    stations: { id: string; equipment: string[] }[];
    wash: string;
    raw_products: string[];
  };
  return {
    stations: doc.stations,
    move,
    wash: doc.wash,
    rawProducts: doc.raw_products,
    tetheredTechniques: [],
  };
}

const equipment = {
  board: { type: equipmentId("cutting-board") },
  skillet: { type: equipmentId("skillet") },
  colander: { type: equipmentId("colander") },
};

const hands = (minutes: number) => ({ attention: "active", duration: `${String(minutes)} min` });
const water = { id: "water", kind: "input", product: productId("water"), qty: "1 [cup_us]" };
const chop = {
  id: "chop",
  kind: "op",
  technique: techniqueId("chop"),
  in: ["water"],
  uses: ["board"],
  text: "Chop.",
  time: hands(5),
};

/** A one-output recipe from these ops; the last one makes the output. */
function recipe(ops: readonly { readonly id: string }[]) {
  const impl = Implementation.parse({
    id: "walk",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    equipment,
    nodes: [water, ...ops],
    outputs: { out: { from: ops[ops.length - 1]?.id } },
  });
  const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
  return { l, exp: expand(l, "walk") };
}

const op = (id: string, from: string, uses: readonly string[], time: object = hands(5)) => ({
  id,
  kind: "op",
  technique: techniqueId("stir"),
  in: [from],
  uses,
  text: "Stir.",
  time,
});

const times = (tl: Timeline) => tl.tasks.map((t) => [t.node, t.start, t.end]);
const moves = (tl: Timeline) => tl.tasks.filter((t) => t.kind === "move");

describe("moving between stations (#395)", () => {
  const counterThenStove = recipe([chop, op("fry", "chop", ["skillet"])]);

  it("adds a move to the later step's station, pushing the earlier step", () => {
    const { l, exp } = counterThenStove;
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual([
      ["chop", -630, -330],
      ["move@stove", -330, -300],
      ["fry", -300, 0],
    ]);
    expect(moves(tl)[0]).toMatchObject({
      load: 100,
      kind: "move",
      resources: ["cook"],
      range: { min: 30, max: 30 },
    });
    expect(tl.goals.S).toBe(630);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, l, tl, { stations: stations() })).toEqual([]);
  });

  it("takes the move time from the station data", () => {
    const { l, exp } = counterThenStove;
    expect(times(schedule(exp, l, { stations: stations("2 min") }))).toEqual([
      ["chop", -720, -420],
      ["move@stove", -420, -300],
      ["fry", -300, 0],
    ]);
  });

  it("adds nothing when the move time is zero", () => {
    const { l, exp } = counterThenStove;
    expect(schedule(exp, l, { stations: stations("0 s") })).toEqual(schedule(exp, l));
  });

  it("numbers a second move to the same station", () => {
    const { l, exp } = recipe([
      chop,
      op("fry", "chop", ["skillet"]),
      op("slice", "fry", ["board"]),
      op("sear", "slice", ["skillet"]),
    ]);
    expect(moves(schedule(exp, l, { stations: stations() })).map((t) => t.node)).toEqual([
      "move@stove",
      "move@counter",
      "move@stove#2",
    ]);
  });

  it("needs no move between two steps at one station", () => {
    const { l, exp } = recipe([chop, op("mince", "chop", ["board"])]);
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual(times(schedule(exp, l)));
  });

  it("needs no move when a step with no station comes between", () => {
    const { l, exp } = recipe([chop, op("stir", "chop", []), op("fry", "stir", ["skillet"])]);
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual(times(schedule(exp, l)));
  });

  it("needs no move when a passive step comes between", () => {
    const { l, exp } = recipe([
      chop,
      op("rest", "chop", [], { attention: "passive", duration: "10 min" }),
      op("fry", "rest", ["skillet"]),
    ]);
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual(times(schedule(exp, l)));
  });

  it("leaves steps that may not wait back to back, with no move and no issue", () => {
    const drain = { ...op("drain", "water", ["colander"]), storage: [{ max: "0 s" }] };
    const { l, exp } = recipe([drain, op("toss", "drain", ["skillet"])]);
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual(times(schedule(exp, l)));
    expect(tl.issues).toEqual(schedule(exp, l).issues);
  });

  it("replans a late step with its move, after now", () => {
    const { l, exp } = counterThenStove;
    const tl = schedule(exp, l, { stations: stations() });
    const late = replan(
      exp,
      l,
      tl,
      { now: -200, done: [{ node: "chop", start: -500, end: -200 }], running: [] },
      { stations: stations() },
    );
    expect(times(late)).toEqual([
      ["chop", -500, -200],
      ["move@stove", -200, -170],
      ["fry", -170, 130],
    ]);
  });

  it("labels a move in the text timeline", () => {
    const { l, exp } = counterThenStove;
    const text = renderTimeline(schedule(exp, l, { stations: stations() }), exp, 18 * 60);
    expect(text).toContain("move@stove (move; inferred)");
  });

  it("shows the destination of a move with an opaque event ID", () => {
    const { l, exp } = counterThenStove;
    const plan = schedule(exp, l, { stations: stations() });
    const tasks = plan.tasks.map((t) => (t.kind === "move" ? { ...t, node: "event-6" } : t));
    expect(renderTimeline({ ...plan, tasks }, exp, 18 * 60)).toContain("event-6 (move; inferred) to stove");
  });

  it("never has the cook move while doing other hands-on work, in any fixture", () => {
    let checked = 0;
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const tl = schedule(expand(lib, impl.id), lib, { stations: stations() });
      const loaded = tl.tasks.filter((t) => t.load > 0 && t.end > t.start);
      for (const m of moves(tl)) {
        expect(m.end - m.start, impl.id).toBe(30);
        for (const t of loaded)
          if (t !== m) expect(m.end <= t.start || t.end <= m.start, `${impl.id}: ${m.node} / ${t.node}`).toBe(true);
        // It sits right before the step it walks to, or right after the one it walks from.
        expect(
          loaded.some((t) => t !== m && (t.start === m.end || t.end === m.start)),
          `${impl.id}: ${m.node}`,
        ).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

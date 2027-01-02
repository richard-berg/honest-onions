// Target: packages/engines/test/schedule-pipeline.test.ts
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EquipmentSnapshot, EquipmentTypes, Implementation } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import {
  type ScheduleOptions,
  type Timeline,
  replan,
  schedule,
  startPrerequisites,
  stationDataOf,
  validateTimeline,
} from "../src/schedule/index.ts";

const reference = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../reference-data/${path}`, import.meta.url), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(reference("equipment-types.json")).equipment_types);
const kitchen = resolveEquipment(EquipmentSnapshot.parse(reference("kitchens/typical-us-apartment.json")), registry);
const equipment = { kitchen, registry };

const PER = "1 {tortilla}";
/** A per-item step over its first input: `seconds` of food time per tortilla, passing the tortillas on. */
const perItem = (id: string, from: readonly (string | object)[], time: string, extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("mix"),
  text: id,
  in: from.map((edge, i) => (i ? edge : { ...(typeof edge === "string" ? { from: edge } : edge), timing: true })),
  time: { attention: "active", duration: { per: PER, batch: time } },
  out: { done: { qty: "6 {tortilla}" } },
  ...extra,
});
const passive = (time: string) => ({ time: { attention: "passive", duration: { per: PER, batch: time } } });
const balls = { id: "balls", kind: "input", product: productId("water"), qty: "6 {tortilla}" };

const build = (nodes: readonly object[], last: string, slots: object = {}) => {
  const impl = Implementation.parse({
    id: "tortillas",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    equipment: slots,
    nodes,
    outputs: { out: { from: last } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  return { exp: expand(lib, "tortillas"), lib };
};
/** Roll each tortilla (1 min of hands) while the one before it cooks (2 min, left alone). */
const tortillas = () =>
  build(
    [balls, perItem("roll", ["balls"], "1 min"), perItem("cook", ["roll.done"], "2 min", passive("2 min"))],
    "cook",
  );

const times = (tl: Timeline) =>
  Object.fromEntries(tl.tasks.map((t) => [t.node, { start: t.start, end: t.end, load: t.load }]));
const plan = ({ exp, lib }: ReturnType<typeof build>, opts: ScheduleOptions = {}) => schedule(exp, lib, opts);

describe("schedule: two per-item steps pipeline", () => {
  it("overlaps them: one tortilla leaves every cook time, and the second starts one roll later", () => {
    const tl = plan(tortillas());
    expect(times(tl)).toEqual({
      roll: { start: -780, end: -120, load: 50 },
      cook: { start: -720, end: 0, load: 0 },
    });
    expect(tl.issues).toEqual([]);
  });

  it("lengthens the cycle to both hands times, a second at a time until the rounded loads fit the cook", () => {
    // Hands: 60 s + 120 s = 180 s, but 34% + 67% is over 100%; at 182 s the loads are 33% and 66%.
    const tl = plan(
      build([balls, perItem("roll", ["balls"], "1 min"), perItem("cook", ["roll.done"], "2 min")], "cook"),
    );
    expect(times(tl)).toEqual({
      roll: { start: -1090, end: -120, load: 33 },
      cook: { start: -1030, end: 0, load: 66 },
    });
    expect(tl.issues).toEqual([]);
  });

  it("is accepted by validateTimeline", () => {
    const made = tortillas();
    const tl = plan(made);
    expect(times(tl)["roll"]?.start).toBe(-780);
    expect(startPrerequisites(made.exp, made.lib, tl).get("cook")).toEqual([]);
    expect(validateTimeline(made.exp, made.lib, tl)).toEqual([]);
  });

  it("is still checked by validateTimeline: the second may not get ahead of the first", () => {
    const made = tortillas();
    const tl = plan(made);
    const early = {
      ...tl,
      tasks: tl.tasks.map((t) => (t.node === "cook" ? { ...t, start: t.start - 30, end: t.end - 30 } : t)),
    };
    expect(validateTimeline(made.exp, made.lib, early)).toEqual(["cook starts before roll ends"]);
  });

  it("overlaps steps that use different equipment, with or without station data", () => {
    const slots = { board: { type: equipmentId("cutting-board") }, pan: { type: equipmentId("skillet") } };
    const made = build(
      [
        balls,
        perItem("roll", ["balls"], "1 min", { uses: ["board"] }),
        perItem("cook", ["roll.done"], "2 min", { ...passive("2 min"), uses: ["pan"] }),
      ],
      "cook",
      slots,
    );
    for (const opts of [{ equipment }, { equipment, stations: stationDataOf(reference("stations.json")) }]) {
      const tl = plan(made, opts);
      expect(times(tl)["roll"]).toMatchObject({ start: -780, end: -120 });
      expect(times(tl)["cook"]).toMatchObject({ start: -720, end: 0 });
      expect(validateTimeline(made.exp, made.lib, tl, opts)).toEqual([]);
    }
  });
});

describe("schedule: replanning a pipeline", () => {
  it("moves the second step with a first step that started late", () => {
    const made = tortillas();
    const tl = plan(made);
    const out = replan(made.exp, made.lib, tl, { now: -470, done: [], running: [{ node: "roll", start: -480 }] });
    expect(times(out)).toEqual({
      roll: { start: -480, end: 180, load: 50 },
      cook: { start: -420, end: 300, load: 0 },
    });
    expect(out.issues).toEqual(["cook: ends 5 min after serving"]);
  });

  it("ends a running second step one item's time after a first step that overruns", () => {
    const made = tortillas();
    const tl = plan(made);
    const cook = { node: "cook", start: -720 };
    // Planned to end at -120, the rolling is still going at -20: the last tortilla then needs its 2 min in the pan.
    const late = replan(made.exp, made.lib, tl, { now: -20, done: [], running: [{ node: "roll", start: -780 }, cook] });
    expect(times(late)).toEqual({
      roll: { start: -780, end: -20, load: 50 },
      cook: { start: -720, end: 100, load: 0 },
    });
    expect(late.issues).toEqual(["cook: ends 1 min 40 s after serving"]);

    const rolled = replan(made.exp, made.lib, tl, {
      now: -10,
      done: [{ node: "roll", start: -780, end: -30 }],
      running: [cook],
    });
    expect(times(rolled)["cook"]).toEqual({ start: -720, end: 90, load: 0 });
  });

  it("keeps a running second step's planned end when the first step finishes early", () => {
    const made = tortillas();
    const tl = plan(made);
    const out = replan(made.exp, made.lib, tl, {
      now: -300,
      done: [{ node: "roll", start: -780, end: -310 }],
      running: [{ node: "cook", start: -720 }],
    });
    expect(times(out)["cook"]).toEqual({ start: -720, end: 0, load: 0 });
    expect(out.issues).toEqual([]);
  });

  it("changes nothing before the first step starts", () => {
    const made = tortillas();
    const tl = plan(made);
    expect(times(tl)["roll"]?.start).toBe(-780);
    expect(startPrerequisites(made.exp, made.lib, tl).get("cook")).toEqual([]);
    const out = replan(made.exp, made.lib, tl, { now: -4000, done: [], running: [] });
    expect(out.tasks).toEqual(tl.tasks);
    expect(out.issues).toEqual([]);
  });
});

describe("schedule: steps that don't pipeline run one after the other", () => {
  const sequential = (tl: Timeline, first: string, second: string) => {
    const at = times(tl);
    expect(at[second]?.start).toBeGreaterThanOrEqual(at[first]?.end ?? Infinity);
  };
  const lengths = (tl: Timeline) => Object.fromEntries(tl.tasks.map((t) => [t.node, t.end - t.start]));

  it("when their counts differ", () => {
    const some = { id: "sheets", kind: "input", product: productId("water"), qty: "4 {tortilla}" };
    const tl = plan(
      build(
        [balls, some, perItem("roll", ["balls"], "1 min"), perItem("cook", ["sheets", "roll.done"], "2 min")],
        "cook",
      ),
    );
    sequential(tl, "roll", "cook");
    expect(lengths(tl)).toEqual({ roll: 360, cook: 480 });
  });

  it("when there is only one item", () => {
    const one = { ...balls, qty: "1 {tortilla}" };
    const tl = plan(
      build(
        [
          one,
          perItem("roll", ["balls"], "1 min", { out: { done: { qty: "1 {tortilla}" } } }),
          perItem("cook", ["roll.done"], "2 min"),
        ],
        "cook",
      ),
    );
    sequential(tl, "roll", "cook");
    expect(lengths(tl)).toEqual({ roll: 60, cook: 120 });
  });

  it("when something else also waits for the first step", () => {
    const nodes = [
      balls,
      perItem("roll", ["balls"], "1 min"),
      perItem("cook", ["roll.done"], "2 min"),
      {
        id: "wipe",
        kind: "op",
        technique: techniqueId("mix"),
        text: "wipe",
        after: ["roll"],
        time: { attention: "active", duration: "1 min" },
      },
      {
        id: "serve",
        kind: "op",
        technique: techniqueId("mix"),
        text: "serve",
        in: ["cook.done"],
        after: ["wipe"],
        time: { attention: "active", duration: "1 min" },
      },
    ];
    const tl = plan(build(nodes, "serve"));
    sequential(tl, "roll", "cook");
    expect(lengths(tl)).toMatchObject({ roll: 360, cook: 720 });
  });

  it("keeps serial timing when overlapping depends on moving a vessel already taken by the consumer", () => {
    const kitchen = resolveEquipment(
      EquipmentSnapshot.parse({
        format: "recipe-graph/2.0",
        id: "pans",
        name: "Pans",
        items: ["dutch-oven", "stockpot", "saucepan", "skillet"].map((type) => ({ type: equipmentId(type) })),
      }),
      registry,
    );
    const choice = (other: string) => ({ choice: [{ type: equipmentId("dutch-oven") }, { type: equipmentId(other) }] });
    const made = build(
      [
        balls,
        perItem("roll", ["balls"], "1 min", { uses: ["pot", "small"], storage: [{ max: "0 s" }] }),
        perItem("cook", ["roll.done"], "2 min", { ...passive("2 min"), uses: ["pan", "sauce"] }),
      ],
      "cook",
      {
        pot: { type: equipmentId("pot") },
        small: choice("saucepan"),
        pan: choice("skillet"),
        sauce: choice("saucepan"),
      },
    );
    const opts = { equipment: { kitchen, registry } };
    const tl = plan(made, opts);
    expect(times(tl)).toEqual({
      roll: { start: -1080, end: -720, load: 100 },
      cook: { start: -720, end: 0, load: 0 },
    });
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(made.exp, made.lib, tl, opts)).toEqual([]);
  });

  it("when they need the same item of equipment", () => {
    const made = build(
      [
        balls,
        perItem("press", ["balls"], "1 min", { uses: ["pan"] }),
        perItem("cook", ["press.done"], "2 min", { ...passive("2 min"), uses: ["pan"] }),
      ],
      "cook",
      { pan: { type: equipmentId("skillet") } },
    );
    const tl = plan(made, { equipment });
    sequential(tl, "press", "cook");
    expect(lengths(tl)).toEqual({ press: 360, cook: 720 });
  });

  it("when three per-item steps come in a row", () => {
    const nodes = [
      balls,
      perItem("roll", ["balls"], "1 min"),
      perItem("cook", ["roll.done"], "2 min"),
      perItem("brush", ["cook.done"], "1 min"),
    ];
    const tl = plan(build(nodes, "brush"));
    sequential(tl, "roll", "cook");
    sequential(tl, "cook", "brush");
    expect(lengths(tl)).toEqual({ roll: 360, cook: 720, brush: 360 });
  });
});

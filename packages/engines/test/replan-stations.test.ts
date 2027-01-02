// Target: packages/engines/test/replan-stations.test.ts
// replan() keeps close steps close, and no move lands on an addition (#429).
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { replan, schedule, startPrerequisites, validateTimeline } from "../src/schedule/index.ts";
import type { StationData, Timeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const ref = join(import.meta.dirname, "../../reference-data");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);

function stations(): StationData {
  const doc = read(join(ref, "stations.json")) as {
    stations: { id: string; equipment: string[] }[];
    raw_products: string[];
  };
  return {
    stations: doc.stations,
    move: "~30 s",
    wash: "~30 s",
    rawProducts: doc.raw_products,
    tetheredTechniques: [],
  };
}

const equipment = {
  board: { type: equipmentId("cutting-board") },
  skillet: { type: equipmentId("skillet") },
  colander: { type: equipmentId("colander") },
  pot: { type: equipmentId("saucepan") },
};

const five = { attention: "active", duration: "5 min" };
const input = (id: string, product: string) => ({ id, kind: "input", product: productId(product), qty: "1" });
const op = (id: string, from: readonly unknown[], uses: readonly string[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("stir"),
  in: from,
  uses,
  text: "Stir.",
  time: five,
  ...extra,
});

/** A recipe from these nodes, with one output for each named node. */
function recipe(nodes: readonly { readonly id: string }[], outputs: readonly string[]) {
  const bundle = Bundle.parse({
    format: "recipe-graph/2.0",
    implementations: [
      {
        id: "stations-walk",
        produces: outputs.map((port) => ({ port, product: productId("water") })),
        params: {},
        equipment,
        nodes,
        outputs: Object.fromEntries(outputs.map((port) => [port, { from: port }])),
      },
    ],
  });
  const l = buildLibrary([...bundles, bundle]);
  return { l, exp: expand(l, "stations-walk") };
}

const times = (tl: Timeline) => tl.tasks.map((t) => [t.node, t.start, t.end]);
const start = (tl: Timeline) => Math.min(...tl.tasks.map((t) => t.start));

/** Drain in the colander (sink), then at once toss in the skillet (stove). */
const drainThenToss = (product: string) =>
  recipe(
    [
      input("food", product),
      op("drain", ["food"], ["colander"], { storage: [{ max: "0 s" }] }),
      op("toss", ["drain"], ["skillet"]),
    ],
    ["toss"],
  );

describe("replan() with stations (#429)", () => {
  it.each([
    { station: undefined, problem: "no station assigned" },
    { station: "patio", problem: "unknown station patio" },
  ])("clears $problem after rebinding both a missing and a surviving step", ({ station, problem }) => {
    const counter = { place: "counter", time: { attention: "active", duration: "1 min" } };
    const { l, exp } = recipe(
      [input("water", "water"), op("mix", ["water"], [], counter), op("serve", ["mix"], [], counter)],
      ["serve"],
    );
    const people = {
      assigned: new Map([
        ["mix", "Ada"],
        ["serve", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const opts = { stations: stations(), service: { places: new Map([["counter", "counter"]]) } };
    const plan = schedule(exp, l, opts);
    expect(plan.issues).toEqual([]);
    const edited = { ...plan, tasks: plan.tasks.filter((t) => t.node !== "mix") };
    const progress = { now: 0, done: [], running: [] };
    const invalid = replan(exp, l, edited, progress, {
      stations: opts.stations,
      people,
      ...(station ? { service: { places: new Map([["counter", station]]) } } : {}),
    });
    expect(invalid.issues).toEqual([
      "mix: missing task",
      `mix: ${problem} for place counter`,
      `serve: ${problem} for place counter`,
    ]);
    const unrelated = ["serve: unknown station patio for place grill", "other: no station assigned for place counter"];
    const saved = { ...invalid, issues: [...invalid.issues, ...unrelated] };
    const restored = replan(exp, l, saved, progress, { ...opts, people });
    expect(restored.tasks).toMatchObject([
      { node: "serve", start: -60, end: 0, assignment: { station: "counter", person: "Ben" } },
    ]);
    expect(restored.issues).toEqual(["mix: missing task", ...unrelated]);
  });

  it("clears the tether warning after restoring an unbound place on a surviving step", () => {
    const time = { attention: "active", duration: "1 min" };
    const technique = techniqueId("deep-fry");
    const { l, exp } = recipe(
      [
        input("water", "water"),
        input("stock", "water"),
        op("fry", ["water"], [], { technique, place: "table", time: { ...time, attention: "passive" } }),
        op("mix", ["stock"], [], { place: "counter", time }),
        op("serve", ["mix", "fry"], [], { time }),
      ],
      ["serve"],
    );
    const data = { ...stations(), tetheredTechniques: [technique] };
    const places = new Map([["counter", "counter"]]);
    const opts = { stations: data, service: { places: new Map(places).set("table", "counter") } };
    const plan = schedule(exp, l, opts);
    expect(times(plan)).toEqual([
      ["fry", -120, -60],
      ["mix", -120, -60],
      ["serve", -60, 0],
    ]);
    const edited = { ...plan, tasks: plan.tasks.filter((task) => task.node !== "serve") };
    const people = {
      assigned: new Map([
        ["mix", "Ada"],
        ["fry", "Ada"],
      ]),
      available: new Map([["Ada", []]]),
    };
    const progress = { now: 0, done: [], running: [] };
    const unbound = replan(exp, l, edited, progress, { stations: data, service: { places }, people });
    expect(unbound.issues).toEqual([
      "serve: missing task",
      "fry: no station assigned for place table",
      "mix: needs Ada while fry keeps them there",
    ]);
    const restored = replan(exp, l, unbound, progress, { ...opts, people });
    expect(restored.issues).toEqual(["serve: missing task"]);
    expect(validateTimeline(exp, l, restored, { ...opts, people })).toEqual(restored.issues);

    const across = replan(exp, l, edited, progress, {
      stations: data,
      service: { places: new Map(places).set("table", "stove") },
      people,
    });
    expect(across.issues).toContain("mix: needs Ada while fry keeps them at the stove");
    for (const previous of [across, unbound]) {
      const unrelated = "mix: needs Ada while another step keeps them at the stove";
      const deleted = {
        ...previous,
        tasks: previous.tasks.filter((task) => task.node !== "fry"),
        issues: [...previous.issues, unrelated],
      };
      const next = replan(exp, l, deleted, progress, { ...opts, people });
      expect(new Set(next.issues)).toEqual(new Set(["serve: missing task", "fry: missing task", unrelated]));
    }
  });

  it("clears a known cook's tether warning when both conflicting steps are deleted", () => {
    const time = { attention: "active", duration: "1 min" };
    const technique = techniqueId("deep-fry");
    const { l, exp } = recipe(
      [
        input("water", "water"),
        input("stock", "water"),
        op("fry", ["water"], [], { technique, place: "table", time: { ...time, attention: "passive" } }),
        op("mix", ["stock"], [], { place: "counter", time }),
        op("blend", ["mix", "fry"], [], { time }),
        op("serve", ["blend"], [], { time }),
      ],
      ["serve"],
    );
    const data = { ...stations(), tetheredTechniques: [technique] };
    const people = {
      assigned: new Map([
        ["mix", "Ada"],
        ["fry", "Ada"],
        ["blend", "Ben"],
        ["serve", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const opts = (station: string) => ({
      stations: data,
      service: {
        places: new Map([
          ["counter", "counter"],
          ["table", station],
        ]),
      },
      people,
    });
    const progress = { now: 0, done: [], running: [] };
    const plan = schedule(exp, l, opts("counter"));
    const edited = { ...plan, tasks: plan.tasks.filter((t) => t.node !== "serve") };
    const across = replan(exp, l, edited, progress, opts("stove"));
    expect(across.issues).toEqual(["serve: missing task", "mix: needs Ada while fry keeps them at the stove"]);

    const unrelated = [
      "mix: needs Eve while fry keeps them at the stove",
      "mix: needs Ada while another step keeps them at the stove",
      "blend: missing task for tray",
    ];
    const remaining = {
      ...across,
      tasks: across.tasks.filter((t) => t.node === "blend"),
      issues: [...across.issues, ...unrelated],
    };
    const next = replan(exp, l, remaining, progress, opts("counter"));
    const missing = validateTimeline(exp, l, next, opts("counter"));
    expect(new Set(missing)).toEqual(new Set(["mix: missing task", "fry: missing task", "serve: missing task"]));
    expect(new Set(next.issues)).toEqual(new Set([...missing, ...unrelated]));
  });

  it.each(["water", "egg"])("keeps a no-wait pair back to back when nothing is late (%s)", (product) => {
    const { l, exp } = drainThenToss(product);
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const again = replan(exp, l, plan, { now: start(plan), done: [], running: [] }, opts);
    expect(times(again)).toEqual(times(plan));
    expect(again.issues).toEqual(plan.issues);
  });

  it.each([
    { step: "drain", walked: -119, rebind: false },
    { step: "drain", walked: -60, rebind: false },
    { step: "strain", walked: -60, rebind: false },
    { step: "drain", walked: -120, rebind: true },
  ])("preserves the immediate handoff from $step when another cook arrives at $walked", ({ step, walked, rebind }) => {
    const time = { attention: "active", duration: "1 min" };
    const { l, exp } = recipe(
      [
        input("water", "water"),
        op("cut", ["water"], ["board"], { time }),
        op(step, ["cut"], ["colander"], { time, storage: [{ max: "0 s" }] }),
        op("toss", [step], ["skillet"], { time, ...(rebind ? { place: "table" } : {}) }),
      ],
      ["toss"],
    );
    const opts = (station: string) => ({
      stations: stations(),
      ...(rebind ? { service: { places: new Map([["table", station]]) } } : {}),
    });
    const plan = schedule(exp, l, opts("sink"));
    expect(times(plan)).toEqual([
      ["cut", -210, -150],
      ["move@sink", -150, -120],
      [step, -120, -60],
      ["toss", -60, 0],
    ]);
    const people = {
      assigned: new Map([
        ["cut", "Ada"],
        ["move@sink", "Ada"],
        [step, "Ben"],
        ["toss", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const progress = {
      now: -60,
      done: [
        { node: "cut", start: -210, end: -150 },
        { node: "move@sink", start: walked - 30, end: walked },
        { node: step, start: -120, end: -60 },
      ],
      running: [],
    };
    const options = { ...opts("stove"), people };
    const again = replan(exp, l, plan, progress, options);
    expect(again.tasks).toHaveLength(4);
    expect(again.tasks).toContainEqual(expect.objectContaining({ node: "toss", start: -60, end: 0 }));
    expect(again.issues).toEqual([]);
    expect(validateTimeline(exp, l, again, options)).toEqual([]);
    expect(replan(exp, l, again, progress, options)).toEqual(again);
  });

  it("drops a move that would land on an addition to a step running alongside", () => {
    const { l, exp } = recipe(
      [
        input("onion", "water"),
        input("stock", "water"),
        input("salt", "water"),
        op("chop", ["onion"], ["board"]),
        op("fry", ["chop"], ["skillet"]),
        op("simmer", ["stock", { from: "salt", interject: { at: "870 s" } }], ["pot"], {
          time: { attention: "passive", duration: "20 min" },
        }),
      ],
      ["fry", "simmer"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    expect(plan.tasks.find((t) => t.node === "simmer")?.additions?.map((a) => a.at)).toEqual([-330]);
    expect(plan.tasks.filter((t) => t.kind === "move")).toEqual([]);
    expect(plan.issues).toEqual([]);
    expect(validateTimeline(exp, l, plan, opts)).toEqual([]);
  });

  it("reserves an addition for the simmer's owner while another person fries", () => {
    const time = { ...five, attention: "passive" };
    const { l, exp } = recipe(
      [
        input("salt", "water"),
        op("simmer", [{ from: "salt", interject: { at: "2 min" } }], ["pot"], { time }),
        op("fry", [], ["skillet"]),
        op("rest", [], ["board"], { time }),
      ],
      ["simmer", "fry", "rest"],
    );
    const data = stations();
    const original = schedule(exp, l, { stations: data });
    const simmer = original.tasks.find((t) => t.node === "simmer")!;
    const plan = { ...original, tasks: original.tasks.map((t) => ({ ...t, start: simmer.start, end: simmer.end })) };
    const progress = { now: simmer.start, done: [], running: [{ node: "simmer", start: simmer.start }] };
    const options = (fry: string) => ({
      stations: data,
      people: {
        assigned: new Map([
          ["simmer", "Ada"],
          ["rest", "Ben"],
          ["fry", fry],
        ]),
        available: new Map([
          ["Ada", []],
          ["Ben", []],
        ]),
      },
    });
    expect(validateTimeline(exp, l, plan, options("Ben"))).toEqual([]);
    const together = replan(exp, l, plan, progress, options("Ben"));
    expect(together.issues).toEqual([]);
    expect(together.tasks.find((t) => t.node === "fry")?.start).toBe(simmer.start);
    expect(together.tasks.find((t) => t.node === "simmer")?.additions).toEqual([
      { from: "salt", at: simmer.start + 120, cost: 15 },
    ]);
    const same = replan(exp, l, plan, progress, options("Ada"));
    expect(same.tasks.find((t) => t.node === "fry")?.start).toBe(simmer.start + 135);
  });

  it("retains an opaque event ID for the same move before the same step", () => {
    const { l, exp } = recipe(
      [input("onion", "water"), op("chop", ["onion"], ["board"]), op("fry", ["chop"], ["skillet"])],
      ["fry"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const saved = { ...plan, tasks: plan.tasks.map((t) => (t.kind === "move" ? { ...t, node: "walk-17" } : t)) };
    const again = replan(exp, l, saved, { now: 0, done: [], running: [{ node: "chop", start: -630 }] }, opts);
    expect(again.tasks.filter((t) => t.kind === "move")).toMatchObject([
      { node: "walk-17", kind: "move", target: "stove", start: 0, end: 30 },
    ]);
  });

  it("keeps a missing chop separate from the move that occupies its ID", () => {
    const { l, exp } = recipe(
      [input("onion", "water"), op("chop", ["onion"], ["board"]), op("fry", ["chop"], ["skillet"])],
      ["fry"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const tasks = plan.tasks
      .filter((t) => t.node !== "chop")
      .map((t) => (t.kind === "move" ? { ...t, node: "chop" } : t));
    const edited = { ...plan, tasks };
    const missing = "chop#2: missing task";
    expect.soft(validateTimeline(exp, l, edited, opts)).toEqual([missing]);
    const required = startPrerequisites(exp, l, edited, opts);
    expect.soft(required.get("fry")).toEqual(["chop#2", "chop"]);
    expect(required.has("chop#2")).toBe(false);
    const next = replan(exp, l, edited, { now: 0, done: [], running: [] }, opts);
    expect(next.issues).toEqual([...plan.issues, missing]);
    expect(next.tasks).toEqual(tasks);
  });

  it("still walks between stations when a running step is late", () => {
    const { l, exp } = recipe(
      [input("onion", "water"), op("chop", ["onion"], ["board"]), op("fry", ["chop"], ["skillet"])],
      ["fry"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const again = replan(exp, l, plan, { now: 0, done: [], running: [{ node: "chop", start: -630 }] }, opts);
    expect(times(again)).toEqual([
      ["chop", -630, 0],
      ["move@stove", 0, 30],
      ["fry", 30, 330],
    ]);
  });

  it.each([
    { step: "mix", end: -60, walked: -90, who: "Ben" },
    { step: "stir", end: -60, walked: -90, who: "Ben" },
    { step: "mix", end: -90, walked: -60, who: "Ben" },
    { step: "mix", end: -55, walked: -90, who: "Ben" },
    { step: "mix", end: -60, walked: -90, who: "Ada" },
  ])("honours $who's walk starting at $walked when $step ends at $end", ({ step, end, walked, who }) => {
    const time = { attention: "active", duration: "1 min" };
    const { l, exp } = recipe(
      [
        input("water", "water"),
        op(step, ["water"], ["board"], { time }),
        op("serve", [step], [], { time, place: "table" }),
      ],
      ["serve"],
    );
    const opts = { stations: stations(), service: { places: new Map([["table", "stove"]]) } };
    const plan = schedule(exp, l, opts);
    expect(times(plan)).toEqual([
      [step, -150, -90],
      ["move@stove", -90, -60],
      ["serve", -60, 0],
    ]);
    const people = {
      assigned: new Map([
        [step, "Ada"],
        ["move@stove", who],
        ["move@counter", "Ben"],
        ["serve", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const now = Math.max(-60, end);
    const progress = {
      now,
      done: [
        { node: step, start: -150, end },
        { node: "move@stove", start: walked, end: -60 },
      ],
      running: [],
    };
    const next = replan(exp, l, plan, progress, { ...opts, people });
    expect(times(next)).toEqual([
      [step, -150, end],
      ["move@stove", walked, -60],
      ["serve", now, now + 60],
    ]);
    expect(next.issues).toEqual([
      ...(who === "Ada" ? ["move@stove: over-books Ada"] : []),
      ...(now > -60 ? ["serve: ends 5 s after serving"] : []),
    ]);
    expect(replan(exp, l, next, progress, { ...opts, people })).toEqual(next);
    const back = replan(exp, l, next, progress, {
      stations: opts.stations,
      service: { places: new Map([["table", "counter"]]) },
      people,
    });
    expect(times(back)).toEqual([
      [step, -150, end],
      ["move@stove", walked, -60],
      ["move@counter", now, now + 30],
      ["serve", now + 30, now + 90],
    ]);
  });

  it.each([
    { destination: "sink", walking: true, serve: -35 },
    { destination: "counter", walking: false, serve: -30 },
    { destination: "stove", walking: true, serve: -60 },
    { destination: "sink", walking: true, serve: -35, event: "walk-17" },
    { destination: "counter", walking: false, serve: -30, event: "wash@counter" },
  ])(
    "uses the recorded walk to the stove before serving at the $destination ($event)",
    ({ destination, walking, serve, event = "move@stove" }) => {
      const time = { attention: "active", duration: "1 min" };
      const { l, exp } = recipe(
        [
          input("water", "water"),
          op("mix", ["water"], ["board"], { time }),
          op("serve", ["mix"], [], { time, place: "table" }),
        ],
        ["serve"],
      );
      const opts = (station: string) => ({ stations: stations(), service: { places: new Map([["table", station]]) } });
      const original = schedule(exp, l, opts("stove"));
      const plan = { ...original, tasks: original.tasks.map((t) => (t.kind === "move" ? { ...t, node: event } : t)) };
      expect(times(plan)).toEqual([
        ["mix", -150, -90],
        [event, -90, -60],
        ["serve", -60, 0],
      ]);
      const people = {
        assigned: new Map([
          ["mix", "Ada"],
          [event, "Ada"],
          [`move@${destination}`, "Ada"],
          ["serve", "Ben"],
        ]),
        available: new Map([
          ["Ada", []],
          ["Ben", []],
        ]),
      };
      const walk = { node: event, start: -95 };
      const progress = {
        now: walking ? -94 : -60,
        done: [{ node: "mix", start: -155, end: -95 }, ...(walking ? [] : [{ ...walk, end: -65 }])],
        running: walking ? [walk] : [],
      };
      const options = { ...opts(destination), people };
      const again = replan(exp, l, plan, progress, options);
      expect(times(again)).toEqual([
        ["mix", -155, -95],
        [event, -95, -65],
        ...(destination === "stove" ? [] : [[`move@${destination}`, serve - 30, serve]]),
        ["serve", serve, serve + 60],
      ]);
      expect(again.issues).toEqual(serve === -60 ? [] : [`serve: ends ${serve + 60} s after serving`]);
      expect(again.tasks.find((t) => t.node === event)).toMatchObject({ kind: "move", target: "stove" });
      if (destination !== "stove")
        expect(startPrerequisites(exp, l, again, options).get(`move@${destination}`)).toEqual([event]);
      expect(replan(exp, l, again, progress, options)).toEqual(again);
    },
  );

  it("keeps a recorded wash and both walks when a second change sends the cook back to the stove", () => {
    const time = { attention: "active", duration: "1 min" };
    const { l, exp } = recipe(
      [
        input("egg", "egg"),
        op("mix", ["egg"], ["board"], { time }),
        op("serve", ["mix"], [], { time, place: "table" }),
      ],
      ["serve"],
    );
    const people = {
      assigned: new Map([
        ["mix", "Ada"],
        ["wash@sink", "Ada"],
        ["move@stove", "Ada"],
        ["move@sink", "Ada"],
        ["move@stove#2", "Ada"],
        ["serve", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const opts = (station: string) => ({
      stations: stations(),
      service: { places: new Map([["table", station]]) },
      people,
    });
    const plan = schedule(exp, l, opts("stove"));
    const done = [
      { node: "mix", start: -180, end: -120 },
      { node: "wash@sink", start: -120, end: -90 },
    ];
    const stove = { node: "move@stove", start: -90 };
    const sink = replan(exp, l, plan, { now: -80, done, running: [stove] }, opts("sink"));
    expect(times(sink)).toEqual([
      ["mix", -180, -120],
      ["wash@sink", -120, -90],
      ["move@stove", -90, -60],
      ["move@sink", -60, -30],
      ["serve", -30, 30],
    ]);
    const progress = {
      now: -50,
      done: [...done, { ...stove, end: -60 }],
      running: [{ node: "move@sink", start: -60 }],
    };
    const back = replan(exp, l, sink, progress, opts("stove"));
    expect(times(back)).toEqual([
      ["mix", -180, -120],
      ["wash@sink", -120, -90],
      ["move@stove", -90, -60],
      ["move@sink", -60, -30],
      ["move@stove#2", -30, 0],
      ["serve", 0, 60],
    ]);
    expect(back.issues).toEqual(["serve: ends 1 min after serving"]);
    expect(startPrerequisites(exp, l, back, opts("stove")).get("move@stove#2")).toEqual(["move@sink"]);
    expect(replan(exp, l, back, progress, opts("stove"))).toEqual(back);
  });

  it.each([
    { inputProduct: "water", second: "skillet", transition: "move@stove" },
    { inputProduct: "egg", second: "board", transition: "wash@sink" },
  ])("keeps a shared lane when an overlap would skip $transition", ({ inputProduct, second, transition }) => {
    const { l, exp } = recipe(
      [input("food", inputProduct), op("a", ["food"], ["board"]), op("b", [], [second])],
      ["a", "b"],
    );
    const data = stations();
    const original = schedule(exp, l);
    const plan = { ...original, tasks: original.tasks.map((t) => ({ ...t, start: -630, end: -330 })) };
    const people = {
      assigned: new Map([
        ["a", "Ada"],
        [transition, "Ada"],
        ["b", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const progress = { now: -630, done: [], running: [] };
    const next = replan(exp, l, plan, progress, { stations: data, people });
    expect(times(next)).toEqual([
      ["a", -630, -330],
      [transition, -330, -300],
      ["b", -300, 0],
    ]);
    expect(next.issues).toEqual([]);
    expect(startPrerequisites(exp, l, next, { stations: data }).get("b")).toEqual([transition]);
  });

  it("keeps a shared hand wash in progress ahead of the walk and the other person's cooking", () => {
    const { l, exp } = recipe(
      [input("egg", "egg"), op("mix", ["egg"], ["board"]), op("fry", ["mix"], ["skillet"])],
      ["fry"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const people = {
      assigned: new Map(plan.tasks.map((task) => [task.node, task.node === "fry" ? "Ben" : "Ada"])),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const progress = {
      now: -315,
      done: [{ node: "mix", start: -660, end: -360 }],
      running: [{ node: "wash@sink", start: -340 }],
    };
    const again = replan(exp, l, plan, progress, { ...opts, people });
    expect(times(again)).toEqual([
      ["mix", -660, -360],
      ["wash@sink", -340, -310],
      ["move@stove", -310, -280],
      ["fry", -280, 20],
    ]);
    expect(again.tasks.map((task) => task.assignment?.person)).toEqual(["Ada", "Ada", "Ada", "Ben"]);
    expect(again.issues).toEqual(["fry: ends 20 s after serving"]);
  });

  it("reserves a newly required walk after a recorded wash when the destination changes", () => {
    const { l, exp } = recipe(
      [input("egg", "egg"), op("mix", ["egg"], ["board"]), op("fry", ["mix"], ["skillet"], { place: "stove" })],
      ["fry"],
    );
    const options = (place: string) => ({ stations: stations(), service: { places: new Map([["stove", place]]) } });
    const plan = schedule(exp, l, options("counter"));
    expect(times(plan)).toEqual([
      ["mix", -630, -330],
      ["wash@sink", -330, -300],
      ["fry", -300, 0],
    ]);
    const people = {
      assigned: new Map([
        ["mix", "Ada"],
        ["wash@sink", "Ada"],
        ["move@stove", "Ada"],
        ["fry", "Ben"],
      ]),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const progress = {
      now: -320,
      done: [{ node: "mix", start: -630, end: -330 }],
      running: [{ node: "wash@sink", start: -320 }],
    };
    const again = replan(exp, l, plan, progress, { ...options("stove"), people });
    expect(times(again)).toEqual([
      ["mix", -630, -330],
      ["wash@sink", -320, -290],
      ["move@stove", -290, -260],
      ["fry", -260, 40],
    ]);
    expect(again.issues).toEqual(["fry: ends 40 s after serving"]);
  });

  it.each([
    { wash: "60 s", mixed: -390, now: -315, washed: -260, late: "1 min 10 s" },
    { wash: "30 s", mixed: -360, now: -320, washed: -290, late: "40 s" },
    { wash: "30 s", mixed: -360, now: -315, washed: -290, late: "40 s" },
  ])("reserves the walk to the sink after a late $wash hand wash at $now", ({ wash, mixed, now, washed, late }) => {
    const { l, exp } = recipe(
      [input("egg", "egg"), op("mix", ["egg"], ["board"]), op("drain", ["mix"], ["colander"])],
      ["drain"],
    );
    const opts = { stations: { ...stations(), wash } };
    const plan = schedule(exp, l, opts);
    expect(times(plan)).toEqual([
      ["mix", mixed - 300, mixed],
      ["wash@sink", mixed, -330],
      ["move@sink", -330, -300],
      ["drain", -300, 0],
    ]);
    const people = {
      assigned: new Map(plan.tasks.map((task) => [task.node, task.node === "drain" ? "Ben" : "Ada"])),
      available: new Map([
        ["Ada", []],
        ["Ben", []],
      ]),
    };
    const progress = {
      now,
      done: [{ node: "mix", start: mixed - 300, end: mixed }],
      running: [{ node: "wash@sink", start: -320 }],
    };
    const again = replan(exp, l, plan, progress, { ...opts, people });
    expect(times(again)).toEqual([
      ["mix", mixed - 300, mixed],
      ["wash@sink", -320, washed],
      ["move@sink", washed, washed + 30],
      ["drain", washed + 30, washed + 330],
    ]);
    expect(startPrerequisites(exp, l, again, opts).get("move@sink")).toEqual(["wash@sink"]);
    expect(again.issues).toEqual([`drain: ends ${late} after serving`]);
  });

  it.each([
    { place: "counter", washing: false, washed: -60 },
    { place: "counter", washing: true, washed: -45 },
    { place: "stove", washing: false, washed: -90 },
    { place: "stove", washing: true, washed: -45 },
  ])(
    "reserves only the recorded hand wash across a passive wait before serving at the $place (washing: $washing)",
    ({ place, washing, washed }) => {
      const counter = { place: "counter", time: { attention: "active", duration: "1 min" } };
      const { l, exp } = recipe(
        [
          input("egg", "egg"),
          op("mix", ["egg"], [], counter),
          op("wait", ["mix"], [], { time: { attention: "passive", duration: "1 min" } }),
          op("serve", ["wait"], [], { ...counter, place }),
        ],
        ["serve"],
      );
      const opts = {
        stations: stations(),
        service: {
          places: new Map([
            ["counter", "counter"],
            ["stove", "stove"],
          ]),
        },
      };
      const plan = schedule(exp, l, opts);
      expect(times(plan)).toEqual([
        ["mix", -180, -120],
        ["wash@sink", -120, -90],
        ["wait", -120, -60],
        ["serve", -60, 0],
      ]);
      const people = {
        assigned: new Map(plan.tasks.map((task) => [task.node, task.node === "serve" ? "Ben" : "Ada"])),
        available: new Map([
          ["Ada", []],
          ["Ben", []],
        ]),
      };
      const wash = { node: "wash@sink", start: washed - 30 };
      const progress = {
        now: -60,
        done: [
          { node: "mix", start: -180, end: -120 },
          { node: "wait", start: -120, end: -60 },
          ...(washing ? [] : [{ ...wash, end: washed }]),
        ],
        running: washing ? [wash] : [],
      };
      const again = replan(exp, l, plan, progress, { ...opts, people });
      if (washed === -90) {
        expect(times(again)).toEqual(times(plan));
      } else
        expect(times(again)).toEqual([
          ["mix", -180, -120],
          ["wait", -120, -60],
          ["wash@sink", washed - 30, washed],
          ["serve", washed, washed + 60],
        ]);
      expect(again.issues).toEqual(washing ? ["serve: ends 15 s after serving"] : []);
    },
  );

  it("changes no fixture's plan when nothing is late", () => {
    const opts = { equipment: { kitchen, registry }, stations: stations() };
    let checked = 0;
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const exp = expand(lib, impl.id);
      const plan = schedule(exp, lib, opts);
      if (!plan.tasks.length) continue;
      const again = replan(exp, lib, plan, { now: start(plan), done: [], running: [] }, opts);
      expect(times(again), impl.id).toEqual(times(plan));
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });
});

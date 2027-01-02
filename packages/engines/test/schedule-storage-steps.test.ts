import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { loadLexicon } from "@honestonions/techniques";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import {
  type Timeline,
  type Window,
  replan,
  schedule,
  scheduleProblem,
  startPrerequisites,
  validateTimeline,
} from "../src/schedule/index.ts";

const H = 3600;
const step = (technique: string, attention: string | object, duration: string) => ({
  technique: techniqueId(technique),
  text: technique,
  time: { attention, duration },
});
const active = (id: string, extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("mix"),
  text: id,
  time: { attention: "active", duration: "10 min" },
  ...extra,
});

/** `make` (10 min), stored in the fridge, then `finish` (10 min). */
const build = (entry: object, prep = false) => {
  const impl = Implementation.parse({
    id: "stored",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    equipment: {},
    nodes: [
      active("make", { storage: [{ condition: "fridge", max: "3 d", ...entry }] }),
      ...(prep ? [active("prep", { time: { attention: "active", duration: "2 min" } })] : []),
      active("finish", { in: prep ? ["make", "prep"] : ["make"] }),
    ],
    outputs: { out: { from: "finish" } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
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
    expect(by(tl, "make:enter")).toMatchObject({ start: by(tl, "make").end, load: 0, kind: "storage" });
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

  it("keeps a deleted exit as a prerequisite so the consumer cannot appear ready", () => {
    const { exp, lib } = build({ exit: step("warm", "active", "5 min") });
    const opts = { available: windows(H, 900) };
    const tl = schedule(exp, lib, opts);
    expect(tl.appendedStorage).toBeUndefined();
    expect(startPrerequisites(exp, lib, tl, opts).get("finish")).toEqual(["make:exit"]);

    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "make:exit") };
    const next = replan(exp, lib, edited, { now: -24 * H, done: [], running: [] }, opts);
    expect(next.issues).toEqual(["make:exit: missing task"]);
    const required = startPrerequisites(exp, lib, next, opts);
    expect(required.has("make:exit")).toBe(false);
    expect(required.get("finish")).toEqual(["make:exit"]);
  });

  it("keeps a missing producer as a prerequisite for an immediate draw", () => {
    const { exp, lib } = build({ exit: step("warm", "active", "5 min") });
    const tl = schedule(exp, lib);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "make") };
    expect(startPrerequisites(exp, lib, edited).get("finish")).toEqual(["make"]);
  });

  it("counts a lone exit with an opaque event ID in the full storage wait", () => {
    const { exp, lib } = build({ exit: step("warm", "active", "5 min") });
    const plan = schedule(exp, lib, { available: windows(H, 900) });
    const tasks = plan.tasks.map((t) => (t.kind === "storage" ? { ...t, node: "event-17" } : t));
    const tl = { ...plan, tasks };
    const required = startPrerequisites(exp, lib, tl);
    expect(required.get("event-17")).toEqual(["make"]);
    expect(required.get("finish")).toEqual(["event-17"]);
    // The wait to the exit fits in three days, but the wait through the exit to finish does not.
    const end = -72 * H - 720;
    const done = [{ node: "make", start: end - 600, end }];
    const next = replan(exp, lib, tl, { now: end, done, running: [] });
    expect(by(next, "event-17").end).toBe(by(next, "finish").start);
    expect(next.issues).toEqual(["make: fridge cannot cover this wait"]);
    expect(validateTimeline(exp, lib, next)).toEqual(next.issues);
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

describe("storage for only the portion that waits (#141)", () => {
  const impl = Implementation.parse({
    id: "split",
    produces: [
      { port: "out", product: productId("water") },
      { port: "portion", product: productId("water") },
    ],
    params: {},
    equipment: {},
    nodes: [
      active("make", {
        storage: [
          { max: "10 min" }, // The early draw may wait while the rest chills.
          {
            condition: "fridge",
            max: "3 d",
            enter: step("chill", "passive", "1 h"),
            exit: step("warm", "active", "30 min"),
          },
        ],
      }),
      active("take", {
        in: ["make"],
        time: { attention: "active", duration: "50 min" },
        storage: [{ condition: "fridge", max: "3 d" }],
      }),
      active("finish", { in: ["make", "take"] }),
    ],
    outputs: { out: { from: "finish" }, portion: { from: "take" } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  const exp = expand(lib, "split");

  it.each([40, 10])("leaves the early draw in place with a %i minute final window", (late) => {
    const opts = { available: windows((late === 40 ? 70 : 60) * 60, late * 60), serveBy: { portion: -20 * H } };

    const tl = schedule(exp, lib, opts);
    expect(tl.appendedStorage).toBe(late === 40 ? undefined : true);
    expect(by(tl, "make:enter")).toMatchObject({ kind: "storage", phase: "enter", source: "make" });
    expect(by(tl, "make:exit")).toMatchObject({ kind: "storage", phase: "exit", source: "make" });
    expect(by(tl, "make:exit").end).toBe(by(tl, "finish").start);
    expect(by(tl, "take").start).toBeLessThan(by(tl, "make:enter").end);
    expect(tl.issues).toEqual(
      late === 40
        ? []
        : [
            "make:enter: ends while the cook is away, and can't stretch to a window",
            "make:exit: needs the cook, but runs outside the availability windows",
          ],
    );
    expect(validateTimeline(exp, lib, tl, opts)).toEqual(tl.issues);
    const next = replan(exp, lib, tl, { now: -24 * H, done: [], running: [] }, opts);
    expect(next.tasks).toEqual(tl.tasks);
    expect(next.issues).toEqual(tl.issues);
    expect(validateTimeline(exp, lib, next, opts)).toEqual(tl.issues);
  });

  it.each([
    { late: 40, removed: ["make:enter"] },
    { late: 10, removed: ["make:enter", "make:exit"] },
  ])("reports deleted storage steps with a $late minute final window", ({ late, removed }) => {
    const opts = { available: windows((late === 40 ? 70 : 60) * 60, late * 60), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => !removed.includes(t.node)) };
    const missing = removed.map((node) => node + ": missing task");
    expect(validateTimeline(exp, lib, edited, opts)).toEqual(missing);
    const next = replan(exp, lib, edited, { now: 0, done: [], running: [] }, opts);
    expect(next.tasks).toEqual(edited.tasks);
    expect(next.issues).toEqual([...tl.issues, ...missing]);
  });

  it.each([40, 10])("a deleted enter still blocks the exit with a %i minute final window", (late) => {
    const opts = { available: windows((late === 40 ? 70 : 60) * 60, late * 60), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    expect(tl.appendedStorage).toBe(late === 40 ? undefined : true);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "make:enter") };
    const required = startPrerequisites(exp, lib, edited, opts);
    expect(required.get("make:exit")).toEqual(["make:enter"]);
    expect(required.get("take")).toEqual(["make"]);
  });

  it("the late draw waits for the appended exit even when it was deleted", () => {
    const opts = { available: windows(H), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    expect(tl.appendedStorage).toBe(true);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "make:exit") };
    const done = [by(tl, "make"), by(tl, "take")];
    const next = replan(exp, lib, edited, { now: -20 * H, done, running: [] }, opts);
    expect(next.issues).toContain("make:exit: missing task");
    for (const plan of [next, tl]) {
      const required = startPrerequisites(exp, lib, plan, opts);
      expect(required.get("take")).toEqual(["make"]);
      expect(required.get("finish")).toContain("make:exit");
      expect(required.get("finish")).toContain("take");
    }
  });

  it("keeps the storage handoffs when the early consumer is missing", () => {
    const opts = { available: windows(70 * 60, 40 * 60), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    expect(tl.appendedStorage).toBeUndefined();
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "take") };
    const required = startPrerequisites(exp, lib, edited, opts);
    expect(required.get("make:enter")).toEqual(["make"]);
    expect(required.get("make:exit")).toEqual(["make:enter"]);
    expect(required.get("finish")).toContain("take");
    expect(required.get("finish")).toContain("make:exit");
  });

  it("keeps surviving storage steps blocked when the producer and its condition are missing", () => {
    const opts = { available: windows(70 * 60, 40 * 60), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "make") };
    expect(validateTimeline(exp, lib, edited, opts)).toEqual(["make: missing task"]);
    const required = startPrerequisites(exp, lib, edited, opts);
    expect(required.get("make:enter")).toEqual(["make"]);
    expect(required.get("make:exit")).toEqual(["make:enter"]);
    expect(required.get("take")).toEqual(["make"]);
  });

  it("reports both missing recipe and storage tasks and keeps the absent handoffs", () => {
    const opts = { available: windows(70 * 60, 40 * 60), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "take" && t.node !== "make:exit") };
    const missing = ["make:exit: missing task", "take: missing task"];
    expect(validateTimeline(exp, lib, edited, opts)).toEqual(missing);
    const next = replan(exp, lib, edited, { now: -24 * H, done: [], running: [] }, opts);
    expect(next.issues).toEqual(missing);
    const required = startPrerequisites(exp, lib, next, opts);
    expect(required.get("finish")).toContain("take");
    expect(required.get("finish")).toContain("make:exit");

    const repaired = { ...next, tasks: tl.tasks.filter((t) => t.node !== "take") };
    expect(replan(exp, lib, repaired, { now: -24 * H, done: [], running: [] }, opts).issues).toEqual([
      "take: missing task",
    ]);
  });

  it.each([40, 10])("replays opaque storage event IDs with a %i minute final window", (late) => {
    const opts = { available: windows((late === 40 ? 70 : 60) * 60, late * 60), serveBy: { portion: -20 * H } };
    const plan = schedule(exp, lib, opts);
    const enter = late === 40 ? "make:enter" : "event-16";
    const tasks = plan.tasks.map((t) =>
      t.kind === "storage" ? { ...t, node: t.phase === "enter" ? enter : "event-17" } : t,
    );
    const tl = { ...plan, tasks };
    const issues = plan.issues.map((i) => i.replace("make:enter", enter).replace("make:exit", "event-17"));
    expect.soft(validateTimeline(exp, lib, tl, opts)).toEqual(issues);
    const next = replan(exp, lib, tl, { now: -24 * H, done: [], running: [] }, opts);
    expect(next.tasks).toEqual(tasks);
    expect(next.issues).toEqual(issues);
    const required = startPrerequisites(exp, lib, next, opts);
    expect(required.get(enter)).toEqual(["make"]);
    expect(required.get("event-17")).toEqual([enter]);
    expect(required.get("take")).toEqual(["make"]);
    expect(required.get("finish")).toContain("event-17");
  });

  it.each([
    { enter: "event-16", producer: "make" },
    { enter: "make", producer: "make#2" },
  ])("keeps $enter waiting for the missing producer $producer", ({ enter, producer }) => {
    const opts = { available: windows(H), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    const tasks = tl.tasks
      .filter((t) => t.node !== "make")
      .map((t) => (t.kind === "storage" ? { ...t, node: t.phase === "enter" ? enter : "event-17" } : t));
    const edited = { ...tl, tasks };
    expect(validateTimeline(exp, lib, edited, opts)).toEqual([`${producer}: missing task`]);
    const required = startPrerequisites(exp, lib, edited, opts);
    expect(required.get(enter)).toEqual([producer]);
    expect(required.get("event-17")).toEqual([enter]);
    expect(required.get("take")).toEqual([producer]);
  });

  it("keeps a missing exit distinct from an enter that has taken its usual ID", () => {
    const opts = { available: windows(H), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    const tasks = tl.tasks
      .filter((t) => t.kind !== "storage" || t.phase === "enter")
      .map((t) => (t.kind === "storage" ? { ...t, node: "make:exit" } : t));
    const edited = { ...tl, tasks };
    const missing = "make:exit#2: missing task";
    expect(validateTimeline(exp, lib, edited, opts)).toEqual([missing]);
    expect(replan(exp, lib, edited, { now: 0, done: [], running: [] }, opts).issues).toContain(missing);
    const required = startPrerequisites(exp, lib, edited, opts);
    expect(required.get("make:exit")).toEqual(["make"]);
    expect(required.get("finish")).toContain("make:exit#2");
  });

  it("appends the enter step after a delayed producer without holding the early draw", () => {
    const opts = { available: windows(H), serveBy: { portion: -20 * H } };
    const tl = schedule(exp, lib, opts);
    const made = by(tl, "make");
    const done = { ...made, end: made.end + 60 };
    const next = replan(exp, lib, tl, { now: done.end, done: [done], running: [] }, opts);
    expect(by(next, "make:enter").start).toBe(done.end);
    expect(by(next, "take").start).toBe(done.end);
  });
});

describe("the first draw that needs storage (#141)", () => {
  const fridge = {
    condition: "fridge",
    max: "3 d",
    enter: step("chill", "passive", "1 h"),
    exit: step("warm", "passive", "30 min"),
  };
  it.each([true, false])(
    "warms the portion for the third hourly addition when the first two keep as made (enter: %s)",
    (enter) => {
      const impl = Implementation.parse({
        id: "additions",
        params: {},
        equipment: {},
        produces: [
          { port: "out", product: productId("water") },
          { port: "early", product: productId("water") },
        ],
        nodes: [
          active("make", { storage: [{ max: "2 h" }, enter ? fridge : { ...fridge, enter: undefined }] }),
          active("finish", {
            in: [{ from: "make", interject: { every: "1 h" } }],
            time: { attention: "passive", duration: "3 h" },
          }),
        ],
        outputs: { out: { from: "finish" }, early: { from: "make" } },
      });
      const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
      const exp = expand(lib, "additions");
      const opts = { serveBy: { early: -3 * H } };
      const tl = schedule(exp, lib, opts);
      expect(tl.appendedStorage).toBe(true);
      const required = startPrerequisites(exp, lib, tl, opts);
      if (enter) expect(required.get("make:enter")).toEqual(["make"]);
      expect(required.get("make:exit")).toEqual([enter ? "make:enter" : "make"]);
      expect(required.get("finish")).toEqual([]);
      if (!enter) {
        // An unrelated event can have the name normally generated for this output's enter step.
        const unrelated = {
          kind: "preheat" as const,
          target: "oven",
          node: "make:enter",
          start: -H,
          end: 0,
          load: 0,
          resources: [],
          range: { min: H },
        };
        const tasks = [...tl.tasks, unrelated];
        const handoffs = startPrerequisites(exp, lib, { ...tl, tasks }, opts);
        expect(handoffs.get("make:enter")).toEqual([]);
        expect(handoffs.get("make:exit")).toEqual(["make"]);
      }
      expect(by(tl, "make").end).toBe(-3 * H);
      expect(by(tl, "make:exit").end).toBe(0);
      expect(tl.issues).toEqual([]);
      expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
      expect(replan(exp, lib, tl, { now: -6 * H, done: [], running: [] }, opts).tasks).toEqual(tl.tasks);
    },
  );

  const several = (...other: object[]) => {
    const impl = Implementation.parse({
      id: "several",
      params: {},
      equipment: {},
      produces: ["out", "early", "middle"].map((port) => ({ port, product: productId("water") })),
      nodes: [
        active("make", {
          storage: [{ ...fridge, enter: step("chill", "passive", "3 h") }, ...other],
        }),
        active("take", { in: ["make"] }),
        active("finish", { in: ["make"] }),
      ],
      outputs: { out: { from: "finish" }, early: { from: "make" }, middle: { from: "take" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(lib, "several");
    const opts = { serveBy: { early: -4 * H, middle: -50 * 60 } };
    return { exp, lib, opts };
  };

  it("reports when no storage steps can fit before the first stored draw", () => {
    const { exp, lib, opts } = several();
    const tl = schedule(exp, lib, opts);
    expect(by(tl, "make").stored).toBeUndefined();
    const problem = "make: storage steps need at least 3 h 30 min, but only 3 h are available before take";
    expect(tl.issues).toEqual([problem]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([problem]);
    const next = replan(exp, lib, tl, { now: -6 * H, done: [], running: [] }, opts);
    expect(next.tasks).toEqual(tl.tasks);
    expect(next.issues).toEqual([problem]);
  });

  it("rechecks the time for storage when a draw moves", () => {
    const { exp, lib, opts } = several();
    const tl = schedule(exp, lib, opts);
    const done = [by(tl, "make"), { ...by(tl, "take"), start: -70 * 60, end: -H }];
    const next = replan(exp, lib, tl, { now: -H, done, running: [] }, opts);
    const problem = "make: storage steps need at least 3 h 30 min, but only 2 h 50 min are available before take";
    expect(next.issues).toEqual([problem]);
    expect(validateTimeline(exp, lib, next, opts)).toEqual([problem]);
  });

  it("accepts an exact fit before the first stored draw", () => {
    const { exp, lib, opts } = several();
    const later = { serveBy: { ...opts.serveBy, middle: -20 * 60 } };
    const tl = schedule(exp, lib, later);
    expect(by(tl, "make").stored).toBe("fridge");
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, lib, tl, later)).toEqual([]);
    expect(replan(exp, lib, tl, { now: -6 * H, done: [], running: [] }, later).issues).toEqual([]);
  });

  it("requires the exit for both stored portions, even though only the first sets its time", () => {
    const { exp, lib, opts } = several();
    const later = { serveBy: { ...opts.serveBy, middle: -20 * 60 } };
    const tl = schedule(exp, lib, later);
    const required = startPrerequisites(exp, lib, tl, later);
    expect(required.get("take")).toEqual(["make:exit"]);
    expect(required.get("finish")).toEqual(["make:exit"]);
  });

  it("selects a condition whose steps fit before the first stored draw, even when the last draw is later", () => {
    const { exp, lib, opts } = several({ condition: "freezer", max: "5 d" });
    const tl = schedule(exp, lib, opts);
    expect(by(tl, "make").stored).toBe("freezer");
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
  });
});

describe("intermittent storage steps (#141)", () => {
  const lexicon = loadLexicon();
  const enter = step("sear", "intermittent", "10 min");
  const exit = step("warm", { class: "intermittent", polls: "2", poll_cost: "30 s" }, "5 min");

  it("reserves the cook for checks and keeps other active work clear of them", () => {
    const { exp, lib } = build({ enter, exit }, true);
    const opts = { available: windows(H, 17 * 60), lexicon };
    const tl = schedule(exp, lib, opts);
    expect(tl.issues).toEqual([]);
    const start = by(tl, "make:enter").start;
    expect(by(tl, "make:enter")).toMatchObject({
      load: 17,
      resources: ["cook"],
      polls: [100, 200, 300, 400, 500].map((s) => start + s),
    });
    expect(by(tl, "make:exit")).toMatchObject({ load: 20, resources: ["cook"], polls: [-800, -700] });
    expect(by(tl, "prep").end).toBeLessThanOrEqual(by(tl, "make:exit").start);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);

    const late = replan(
      exp,
      lib,
      tl,
      {
        now: -240,
        done: [by(tl, "make"), by(tl, "make:enter")],
        running: [],
      },
      opts,
    );
    expect(by(late, "make:exit")).toMatchObject({ start: -120, load: 20, polls: [-20, 80] });
    expect(late.issues).toContain("make:exit: needs the cook, but runs outside the availability windows");
  });

  it("exports the checks and their share of the cook before placement", () => {
    const { exp, lib } = build({ enter, exit });
    const problem = scheduleProblem(exp, lib, { lexicon });
    expect(problem.tasks.find((t) => t.node === "make")?.storage).toMatchObject([
      {
        enter: { load: 17, poll: { count: 5, cost: 20 } },
        exit: { load: 20, poll: { count: 2, cost: 30 } },
      },
    ]);
  });

  it("reports a conflict when the fallback appends a storage step over active prep", () => {
    // The first window fits only make and the last fits prep and finish.
    // Neither has room for the exit, so it is appended.
    const { exp, lib } = build({ exit }, true);
    const opts = { available: windows(600, 12 * 60), lexicon };
    const tl = schedule(exp, lib, opts);
    expect(by(tl, "make:exit")).toMatchObject({ load: 20, resources: ["cook"], polls: [-800, -700] });
    expect(tl.issues).toContain("prep: over-books the cook or equipment");
    expect(tl.issues).toContain("make:exit: needs the cook, but runs outside the availability windows");
    expect(validateTimeline(exp, lib, tl, opts)).toContain(
      "make:exit: needs the cook, but runs outside the availability windows",
    );
    const next = replan(exp, lib, tl, { now: -24 * H, done: [], running: [] }, opts);
    expect(next.tasks).toEqual(tl.tasks);
    expect(next.goals).toEqual(tl.goals);
    expect(new Set(next.issues)).toEqual(new Set(tl.issues));
    expect(validateTimeline(exp, lib, next, opts)).toEqual(next.issues);
  });

  it("keeps an on-time running fallback exit from moving prep", () => {
    const { exp, lib } = build({ exit }, true);
    const opts = { available: windows(600, 12 * 60), lexicon };
    const tl = schedule(exp, lib, opts);
    const progress = { now: -720, done: [by(tl, "make")], running: [by(tl, "make:exit")] };
    const next = replan(exp, lib, tl, progress, opts);
    expect(next.tasks).toEqual(tl.tasks);
    expect(new Set(next.issues)).toEqual(new Set(tl.issues));
    expect(validateTimeline(exp, lib, next, opts)).toEqual(next.issues);
  });

  it("keeps the actual times and cook load of a late running fallback exit", () => {
    const { exp, lib } = build({ exit }, true);
    const opts = { available: windows(600, 12 * 60), lexicon };
    const tl = schedule(exp, lib, opts);
    const running = [{ node: "make:exit", start: -840 }];
    const next = replan(exp, lib, tl, { now: -720, done: [by(tl, "make")], running }, opts);
    expect(by(next, "make:exit")).toMatchObject({ start: -840, end: -540, polls: [-740, -640] });
    expect(by(next, "prep").start).toBe(-540);
    expect(by(next, "finish").start).toBe(-420);
  });

  it("reports an unattended fallback exit consistently without a lexicon", () => {
    const { exp, lib } = build({ exit }, true);
    const opts = { available: windows(600, 12 * 60) };
    const tl = schedule(exp, lib, opts);
    const unattended = "make:exit: can't be left unattended, but runs while the cook is away";
    expect(by(tl, "make:exit")).toMatchObject({ load: 0, resources: [] });
    expect(tl.issues).toEqual([
      "1 intermittent step(s) are treated as hands-off without a Technique lexicon: make:exit",
      unattended,
    ]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([unattended]);
  });

  it("reports missing defaults only when storage is used", () => {
    const { exp, lib } = build({ enter: step("x", "intermittent", "10 min") });
    expect(schedule(exp, lib, { lexicon }).issues).toEqual([]);
    const tl = schedule(exp, lib, { lexicon, available: windows(H) });
    expect(by(tl, "make:enter").load).toBe(100);
    expect(tl.issues).toEqual([`make:enter: no polling defaults for ${techniqueId("x")}; taking all of the cook`]);
  });

  it("reports hands-off intermittent storage without a lexicon", () => {
    const { exp, lib } = build({ enter });
    const tl = schedule(exp, lib, { available: windows(H) });
    expect(by(tl, "make:enter").load).toBe(0);
    expect(by(tl, "make:enter").polls).toBeUndefined();
    expect(tl.issues).toEqual([
      "1 intermittent step(s) are treated as hands-off without a Technique lexicon: make:enter",
    ]);
  });
});

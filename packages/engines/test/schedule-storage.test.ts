// Target: packages/engines/test/schedule-storage.test.ts
import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { formatRational, Implementation, rat } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { type Timeline, type Window, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

const H = 3600;
const op = (id: string, extra: object) => ({ id, kind: "op", technique: techniqueId("mix"), text: id, ...extra });
const active = (id: string, extra: object = {}) =>
  op(id, { time: { attention: "active", duration: "10 min" }, ...extra });

/** A one-recipe library: make, then finish it in the only other window, `gap` seconds later. */
const build = (storage: readonly object[] | undefined, gap: number, finish: object = {}) => {
  const impl = Implementation.parse({
    id: "stored",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    equipment: {},
    nodes: [active("make", storage ? { storage } : {}), active("finish", { in: ["make"], ...finish })],
    outputs: { out: { from: "finish" } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  // The first window holds only `make`, so it waits from that window's end to `finish`.
  const available: Window[] = [
    [-600 - gap - 600, -600 - gap],
    [-600, 0],
  ];
  return { exp: expand(lib, "stored"), lib, available };
};
const plan = (storage: readonly object[] | undefined, gap: number): Timeline => {
  const { exp, lib, available } = build(storage, gap);
  return schedule(exp, lib, { available });
};
const make = (tl: Timeline) => tl.tasks.find((t) => t.node === "make")!;
const keeps = (tl: Timeline) => tl.issues.filter((i) => /but keeps/.test(i));

describe("schedule: the condition a waiting step's output is stored in (#317)", () => {
  it("names the listed condition when the wait is longer than the output keeps as made", () => {
    const tl = plan([{ condition: "fridge", max: "3 d" }], 20 * H);
    expect(make(tl).stored).toBe("fridge");
    expect(keeps(tl)).toEqual([]);
  });

  it("picks the condition with the shortest limit that covers the wait", () => {
    const storage = [
      { condition: "freezer", max: "90 d" },
      { condition: "fridge", max: "3 d" },
    ];
    expect(make(plan(storage, 20 * H)).stored).toBe("fridge");
    expect(make(plan(storage, 5 * 24 * H)).stored).toBe("freezer");
  });

  it("a condition with no max covers its imputed limit: fridge 3 days, freezer 3 months", () => {
    const storage = [{ condition: "fridge" }, { condition: "freezer" }];
    expect(make(plan(storage, 2 * 24 * H)).stored).toBe("fridge");
    expect(make(plan(storage, 4 * 24 * H)).stored).toBe("freezer");
  });

  it("uses a listed condition for every positive wait when there is no as-made entry (#141)", () => {
    const storage = [{ condition: "freezer" }, { condition: "fridge", max: "2 h" }];
    expect(make(plan(storage, 0))).not.toHaveProperty("stored");
    expect(make(plan(storage, 1)).stored).toBe("fridge");
    expect(make(plan(storage, 2 * H)).stored).toBe("fridge");
    expect(make(plan(storage, 2 * H + 1)).stored).toBe("freezer");
  });

  it("keeps the chosen condition's freshness on an on-time replan", () => {
    const { exp, lib, available } = build([{ condition: "fridge", max: "2 h" }, { condition: "freezer" }], H);
    const tl = schedule(exp, lib, { available });
    expect(make(tl).stored).toBe("fridge");
    expect(tl.goals.F).toBe(0.5);
    const onTime = replan(exp, lib, tl, { now: -4 * H, done: [], running: [] }, { available });
    expect(onTime.tasks).toEqual(tl.tasks);
    expect(onTime.issues).toEqual([]);
    expect(onTime.goals).toEqual(tl.goals);
  });

  it("reports a longer wait that only another condition covers", () => {
    const { exp, lib, available } = build([{ condition: "fridge", max: "2 h" }, { condition: "freezer" }], H);
    const tl = schedule(exp, lib, { available });
    const { start, end } = make(tl);
    const done = [{ node: "make", start: start - 2 * H, end: end - 2 * H }];
    const next = replan(exp, lib, tl, { now: end - 2 * H, done, running: [] });
    expect(make(next).stored).toBe("fridge");
    expect(next.issues).toEqual(["make: fridge cannot cover this wait"]);
    expect(validateTimeline(exp, lib, next)).toEqual(next.issues);
    expect(next.goals.F).toBe(1.5);
  });

  it("rejects an unlisted storage condition on an edited timeline", () => {
    const { exp, lib, available } = build([{ condition: "fridge", max: "2 h" }], H);
    const tl = schedule(exp, lib, { available });
    const tasks = tl.tasks.map((t) => (t.node === "make" ? { ...t, stored: "counter" } : t));
    const edited = { ...tl, tasks };
    const issue = "make: counter is not a listed storage condition";
    expect(validateTimeline(exp, lib, edited)).toEqual([issue]);
    expect(replan(exp, lib, edited, { now: -4 * H, done: [], running: [] }).issues).toEqual([issue]);
  });

  it("keeps an after dependency without storing food already drawn by another step", () => {
    const exit = { technique: techniqueId("warm"), text: "warm", time: { attention: "active", duration: "1 min" } };
    const impl = Implementation.parse({
      id: "order",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {},
      nodes: [
        active("make", { storage: [{ condition: "fridge", max: "2 h", exit }] }),
        active("mix", { in: ["make"] }),
        active("finish", { in: ["mix"], after: ["make"] }),
      ],
      outputs: { out: { from: "finish" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(lib, "order");
    const tl = schedule(exp, lib);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(tl.tasks.map((t) => t.node)).toEqual(["make", "mix", "finish"]);
    expect(tl.issues).toEqual([]);
    // The ordering edge still has its ordinary freshness allowance of two hours.
    expect(tl.goals.F).toBe(0.083);
    expect(validateTimeline(exp, lib, tl)).toEqual([]);
    const tasks = tl.tasks.map((t) => (t.node === "finish" ? { ...t, start: -2400, end: -1800 } : t));
    expect(validateTimeline(exp, lib, { ...tl, tasks })).toContain("finish starts before make ends");
  });

  it("imputes a limit for the listed condition even for a short wait", () => {
    expect(make(plan([{ condition: "fridge" }], H)).stored).toBe("fridge");
  });

  it("allows an as-made entry to cover the wait up to its written or imputed limit", () => {
    const fridge = { condition: "fridge", max: "3 d" };
    expect(make(plan([{ max: "1 h" }, fridge], H))).not.toHaveProperty("stored");
    expect(make(plan([{}, fridge], 2 * H))).not.toHaveProperty("stored");
  });

  it("leaves it unset when no listed condition covers the wait, and reports the limit", () => {
    const tl = plan([{ condition: "fridge", max: "1 d" }], 30 * H);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(keeps(tl)).toEqual(["make: waits 30 h for finish, but keeps 24 h"]);
  });

  it("leaves it unset for an output with no storage", () => {
    expect(make(plan(undefined, 20 * H))).not.toHaveProperty("stored");
  });

  it.each([1, 23 * H])("stores a finished dish that waits %i s for serving", (gap) => {
    const impl = Implementation.parse({
      id: "ahead",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {},
      nodes: [active("make", { storage: [{ condition: "fridge", max: "3 d" }] })],
      outputs: { out: { from: "make" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const tl = schedule(expand(lib, "ahead"), lib, { available: [[-gap - H, -gap]] });
    expect(make(tl).end).toBe(-gap);
    expect(make(tl).stored).toBe("fridge");
    expect(tl.issues).toEqual([]);
  });
});

describe("schedule: making ahead past a written as-made limit (#30)", () => {
  const chili = [{ max: "0 s" }, { condition: "fridge", max: "5 d" }];

  it("stores the output when the windows force a wait the as-made limit forbids", () => {
    const tl = plan(chili, 20 * H);
    expect(make(tl).stored).toBe("fridge");
    expect(tl.issues).toEqual([]);
  });

  it("keeps the as-made limit while no window forces a wait", () => {
    const tl = plan(chili, 0);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(tl.issues).toEqual([]);
  });

  it("reports a wait that no listed condition covers against the as-made limit", () => {
    const tl = plan([{ max: "1 h" }, { condition: "fridge", max: "1 d" }], 30 * H);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(keeps(tl)).toEqual(["make: waits 30 h for finish, but keeps 1 h"]);
  });

  it("does not let an unwritten counter limit stretch a written as-made one", () => {
    const tl = plan([{ max: "30 min" }, { condition: "counter" }], 1 * H);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(keeps(tl)).toEqual(["make: waits 1 h for finish, but keeps 30 min"]);
  });

  it("validates and replans a stored wait against the condition's limit", () => {
    const { exp, lib, available } = build(chili, 20 * H);
    const tl = schedule(exp, lib, { available });
    expect(validateTimeline(exp, lib, tl, { available })).toEqual([]);
    expect(replan(exp, lib, tl, { now: -200000, done: [], running: [] }, { available }).issues).toEqual([]);
  });
});

describe("schedule: a condition's written enter and exit steps must fit in the wait (#30)", () => {
  const step = (technique: string, duration: string) => ({
    technique: techniqueId(technique),
    text: technique,
    time: { attention: "passive", duration },
  });
  const frozen = { condition: "freezer", max: "90 d", enter: step("freeze", "1 h"), exit: step("thaw", "1 d") };

  it("skips a condition whose steps take longer than the wait", () => {
    const storage = [{ condition: "fridge", max: "3 d" }, frozen];
    expect(make(plan(storage, 20 * H)).stored).toBe("fridge");
    expect(make(plan([{ max: "1 h" }, frozen], 20 * H))).not.toHaveProperty("stored");
  });

  it("takes it once the wait is long enough", () => {
    expect(make(plan([{ max: "1 h" }, frozen], 3 * 24 * H)).stored).toBe("freezer");
  });
});

describe("schedule: a stored output's enter and exit steps are tasks (#372)", () => {
  const steps = {
    condition: "fridge",
    max: "3 d",
    enter: {
      technique: techniqueId("chill"),
      text: "cool, then refrigerate",
      time: { attention: "passive", duration: "1 h" },
    },
    exit: { technique: techniqueId("thaw"), text: "let it come up", time: { attention: "active", duration: "10 min" } },
  };

  it("puts the enter step right after the producer and the exit step right before the consumer", () => {
    const tl = plan([steps], 20 * H);
    const by = (n: string) => tl.tasks.find((t) => t.node === n)!;
    const [made, finish] = [by("make"), by("finish")];
    expect(by("make:enter")).toMatchObject({
      start: made.end,
      end: made.end + H,
      load: 0,
      kind: "storage",
      phase: "enter",
    });
    expect(by("make:exit")).toMatchObject({
      start: finish.start - 600,
      end: finish.start,
      load: 100,
      kind: "storage",
      phase: "exit",
    });
    expect(by("make:exit").resources).toEqual(["cook"]);
  });

  it("reports an enter step that runs outside the windows (#383)", () => {
    const tl = plan([steps], 20 * H);
    expect(tl.issues.filter((i) => i.startsWith("make:enter"))).toEqual([
      "make:enter: ends while the cook is away, and can't stretch to a window",
    ]);
    const active = { ...steps, enter: { ...steps.enter, time: { attention: "active", duration: "30 min" } } };
    const hands = plan([active], 20 * H);
    expect(hands.issues).toContain("make:enter: needs the cook, but runs outside the availability windows");
  });

  it("adds none while the output keeps under its as-made entry", () => {
    const tl = plan([{ max: "2 h" }, steps], 2 * H);
    expect(tl.tasks.map((t) => t.node)).toEqual(["make", "finish"]);
  });

  const time = { attention: "active", duration: "5 min" };
  const quick = { ...steps, max: "2 h", enter: { ...steps.enter, time }, exit: { ...steps.exit, time } };
  const shortWait = () => {
    const { exp, lib } = build([quick], H);
    const available: Window[] = [
      [-H - 900, -H],
      [-900, 0],
    ];
    return { exp, lib, available, tl: schedule(exp, lib, { available }) };
  };

  it.each(["finish", "make:exit"])("reports a missing bound task before replaying storage (%s)", (node) => {
    const { exp, lib, tl } = shortWait();
    const items = new Map([["tray", { type: "tray", uses: new Map([[node, {}]]) }]]);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== node) };
    expect(validateTimeline(exp, lib, edited, { items })).toContain(node + ": missing task for tray");
  });

  it("places both steps inside a short wait and preserves them on replan (#141)", () => {
    const { exp, lib, available, tl } = shortWait();
    expect(tl.issues).toEqual([]);
    expect(make(tl).stored).toBe("fridge");
    expect(tl.tasks.find((t) => t.node === "make:enter")?.start).toBe(make(tl).end);
    expect(tl.tasks.find((t) => t.node === "make:exit")?.end).toBe(-600);
    expect(validateTimeline(exp, lib, tl, { available })).toEqual([]);
    const next = replan(exp, lib, tl, { now: -3 * H, done: [], running: [] }, { available });
    expect(next.tasks).toEqual(tl.tasks);
    expect(next.issues).toEqual([]);
  });

  it("counts both placed storage steps toward the full wait on replan (#141)", () => {
    const { exp, lib, tl } = shortWait();
    expect(tl.appendedStorage).toBeUndefined();
    const done = [
      { node: "make", start: -8700, end: -8100 },
      { node: "make:enter", start: -8100, end: -7800 },
    ];
    const next = replan(exp, lib, tl, { now: -7800, done, running: [] });
    // Only 1 h 55 min between storage steps, but 2 h 5 min from make to finish.
    expect(next.tasks.find((t) => t.node === "make:exit")?.start).toBe(-900);
    expect(next.tasks.find((t) => t.node === "finish")?.start).toBe(-600);
    expect(next.goals.F).toBeGreaterThan(1);
    expect(next.issues).toEqual(["make: fridge cannot cover this wait"]);
    expect(validateTimeline(exp, lib, next)).toEqual(next.issues);
  });

  it.each([
    { name: "with steps", entry: steps },
    { name: "without steps", entry: { condition: "fridge", max: "3 d" } },
  ])("reports a new wait on replan if the required storage was never planned ($name)", ({ entry }) => {
    const { exp, lib } = build([entry], 0);
    const tl = schedule(exp, lib);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(validateTimeline(exp, lib, tl)).toEqual([]);
    const { start, end } = make(tl);
    const done = [{ node: "make", start: start - 2 * H, end: end - 2 * H }];
    const next = replan(exp, lib, tl, { now: end - 2 * H, done, running: [] });
    expect(next.tasks.map((t) => t.node)).toEqual(["make", "finish"]);
    expect(make(next)).not.toHaveProperty("stored");
    expect(next.issues).toEqual(["make: waiting requires a listed storage condition"]);
    expect(validateTimeline(exp, lib, next)).toEqual(next.issues);
  });

  it("reports when the only condition's steps cannot fit in a short wait", () => {
    const { exp, lib, available } = build([steps], H);
    const tl = schedule(exp, lib, { available });
    expect(make(tl)).not.toHaveProperty("stored");
    expect(tl.issues).toEqual([
      "make: storage steps need at least 1 h 10 min, but only 1 h are available before finish",
    ]);
    expect(validateTimeline(exp, lib, tl, { available })).toEqual(tl.issues);
  });
});

describe("schedule: a consumer's required state is bridged by an exit step (#373)", () => {
  const needing = (storage: readonly object[], gap: number): Timeline => {
    const impl = Implementation.parse({
      id: "needy",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {},
      nodes: [
        active("make", { storage }),
        active("finish", { in: [{ from: "make", requires: { temp: "65-70 [degF]" } }] }),
      ],
      outputs: { out: { from: "finish" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const available: Window[] = [
      [-600 - gap - 600, -600 - gap],
      [-600, 0],
    ];
    return schedule(expand(lib, "needy"), lib, { available });
  };
  const temper = {
    technique: techniqueId("temper"),
    text: "warm up",
    time: { attention: "passive", duration: "30 min" },
  };
  const noBridge = (tl: Timeline) => tl.issues.filter((i) => /exit step/.test(i));

  it("made just before: roll at once, no storage and no exit step", () => {
    const tl = needing([{ condition: "fridge", max: "2 d", exit: temper }], 0);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(tl.tasks.map((t) => t.node)).toEqual(["make", "finish"]);
  });

  it("made the day before: stores it, then the exit step warms it", () => {
    const tl = needing([{ condition: "fridge", max: "2 d", exit: temper }], 20 * H);
    expect(make(tl).stored).toBe("fridge");
    expect(tl.tasks.map((t) => t.node)).toContain("make:exit");
    expect(noBridge(tl)).toEqual([]);
  });

  it("prefers a condition whose exit step reaches the state", () => {
    const tl = needing(
      [
        { condition: "counter", max: "1 d" },
        { condition: "fridge", max: "2 d", exit: temper },
      ],
      20 * H,
    );
    expect(make(tl).stored).toBe("fridge");
  });

  it("says so when no condition it can wait in has an exit step", () => {
    const tl = needing([{ condition: "fridge", max: "2 d" }], 20 * H);
    expect(noBridge(tl)).toEqual([
      "make: finish needs it at temp 65-70 [degF], but no condition it can wait in has an exit step to reach it",
    ]);
  });
});

describe("schedule: freshness counts the wait against the chosen condition's limit (#374)", () => {
  const storage = [
    { condition: "freezer", max: "90 d" },
    { condition: "fridge", max: "3 d" },
  ];
  // A canonical quantity whose numerator overflows when durationSpan converts it to a number.
  const overflow = `${formatRational(rat(10n ** 309n, 10n ** 307n + 1n))} s`;

  it.each(["make", "finish"])("counts the other wait when the limit on %s is infinite", (node) => {
    const limit = [{ max: overflow }];
    const { exp, lib, available } = build(
      node === "make" ? limit : undefined,
      36,
      node === "finish" ? { storage: limit } : {},
    );
    expect(lib.issues).toEqual([]);
    const tl = schedule(exp, lib, { available: available.map(([a, b]) => [a - 36, b - 36]) });
    expect(tl.issues).toEqual([]);
    // Both waits last 36 seconds. Only the one with a finite limit contributes.
    expect(tl.goals.F).toBe(0.005);
  });

  it("preserves an indeterminate wait when a step duration overflows", () => {
    const { exp, lib } = build(undefined, 0, { time: { attention: "passive", duration: overflow } });
    expect(schedule(exp, lib).goals.F).toBeNaN();
  });

  it("retains fractional waits supplied by availability windows", () => {
    expect(plan([{ max: "1 s" }], 0.5).goals.F).toBe(0.5);
  });

  it("rounds a half-thousandth up after adding the food and serving waits", () => {
    const { exp, lib, available } = build([{ max: "1 h" }], 4);
    const tl = schedule(exp, lib, { available: available.map(([a, b]) => [a - 3610, b - 3610]) });
    expect(tl.issues).toEqual([]);
    // 4 / 3600 + 3610 / 7200 = 0.5025. Rounding each wait first gives 0.502.
    expect(tl.goals.F).toBe(0.503);
  });

  it("divides by the fridge's 3 days, not the freezer's 90, when the fridge covers the wait", () => {
    const tl = plan(storage, 20 * H);
    expect(make(tl).stored).toBe("fridge");
    expect(tl.goals.F).toBeGreaterThan(0.25);
    expect(tl.goals.F).toBeLessThan(0.3);
  });

  it("divides by the freezer's limit once only it covers the wait", () => {
    const tl = plan(storage, 5 * 24 * H);
    expect(make(tl).stored).toBe("freezer");
    expect(tl.goals.F).toBeGreaterThan(0.04);
    expect(tl.goals.F).toBeLessThan(0.07);
  });
});

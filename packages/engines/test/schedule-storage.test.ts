// Target: packages/engines/test/schedule-storage.test.ts
import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { type Timeline, type Window, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

const H = 3600;
const op = (id: string, extra: object) => ({ id, kind: "op", technique: "mix", text: id, ...extra });
const active = (id: string, extra: object = {}) =>
  op(id, { time: { attention: "active", duration: "10 min" }, ...extra });

/** A one-recipe library: make, then finish it in the only other window, `gap` seconds later. */
const build = (storage: readonly object[] | undefined, gap: number) => {
  const impl = Implementation.parse({
    id: "stored",
    produces: [{ port: "out", product: "water" }],
    params: {},
    equipment: {},
    nodes: [active("make", storage ? { storage } : {}), active("finish", { in: ["make"] })],
    outputs: { out: { from: "finish" } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/0-draft", implementations: [impl] }]);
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

  it("leaves it unset while the output still keeps as made: 2 hours when no as-made limit is written", () => {
    const tl = plan([{ condition: "fridge", max: "3 d" }], 2 * H);
    expect(make(tl)).not.toHaveProperty("stored");
  });

  it("leaves it unset when no listed condition covers the wait, and reports the limit", () => {
    const tl = plan([{ condition: "fridge", max: "1 d" }], 30 * H);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(keeps(tl)).toEqual(["make: waits 30 h for finish, but keeps 24 h"]);
  });

  it("leaves it unset for an output with no storage", () => {
    expect(make(plan(undefined, 20 * H))).not.toHaveProperty("stored");
  });

  it("counts the wait for serving: a finished dish made ahead", () => {
    const impl = Implementation.parse({
      id: "ahead",
      produces: [{ port: "out", product: "water" }],
      params: {},
      equipment: {},
      nodes: [active("make", { storage: [{ condition: "fridge", max: "3 d" }] })],
      outputs: { out: { from: "make" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/0-draft", implementations: [impl] }]);
    const tl = schedule(expand(lib, "ahead"), lib, { available: [[-24 * H, -23 * H]] });
    expect(make(tl).stored).toBe("fridge");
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
    technique,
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
    enter: { technique: "chill", text: "cool, then refrigerate", time: { attention: "passive", duration: "1 h" } },
    exit: { technique: "thaw", text: "let it come up", time: { attention: "active", duration: "10 min" } },
  };

  it("puts the enter step right after the producer and the exit step right before the consumer", () => {
    const tl = plan([steps], 20 * H);
    const by = (n: string) => tl.tasks.find((t) => t.node === n)!;
    const [made, finish] = [by("make"), by("finish")];
    expect(by("make:enter")).toMatchObject({ start: made.end, end: made.end + H, load: 0, inferred: true });
    expect(by("make:exit")).toMatchObject({ start: finish.start - 600, end: finish.start, load: 100, inferred: true });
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

  it("adds none while the output keeps as made", () => {
    const tl = plan([steps], 2 * H);
    expect(tl.tasks.map((t) => t.node)).toEqual(["make", "finish"]);
  });
});

describe("schedule: a consumer's required state is bridged by an exit step (#373)", () => {
  const needing = (storage: readonly object[], gap: number): Timeline => {
    const impl = Implementation.parse({
      id: "needy",
      produces: [{ port: "out", product: "water" }],
      params: {},
      equipment: {},
      nodes: [
        active("make", { storage }),
        active("finish", { in: [{ from: "make", requires: { temp: "65-70 [degF]" } }] }),
      ],
      outputs: { out: { from: "finish" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/0-draft", implementations: [impl] }]);
    const available: Window[] = [
      [-600 - gap - 600, -600 - gap],
      [-600, 0],
    ];
    return schedule(expand(lib, "needy"), lib, { available });
  };
  const temper = { technique: "temper", text: "warm up", time: { attention: "passive", duration: "30 min" } };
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

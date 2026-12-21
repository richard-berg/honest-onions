// Target: packages/engines/test/schedule-storage.test.ts
import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { type Timeline, schedule } from "../src/schedule/index.ts";

const H = 3600;
const op = (id: string, extra: object) => ({ id, kind: "op", technique: "mix", text: id, ...extra });
const active = (id: string, extra: object = {}) =>
  op(id, { time: { attention: "active", duration: "10 min" }, ...extra });

/** A one-recipe library: make, then finish it in the only other window, `gap` seconds later. */
const plan = (storage: readonly object[] | undefined, gap: number): Timeline => {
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
  return schedule(expand(lib, "stored"), lib, {
    available: [
      [-600 - gap - 600, -600 - gap],
      [-600, 0],
    ],
  });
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

  it("leaves it unset for a recipe that writes an as-made limit, and reports it as before", () => {
    const tl = plan([{ max: "1 h" }, { condition: "fridge", max: "3 d" }], 20 * H);
    expect(make(tl)).not.toHaveProperty("stored");
    expect(keeps(tl)).toEqual(["make: waits 20 h for finish, but keeps 1 h"]);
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

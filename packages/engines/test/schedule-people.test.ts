import { equipmentId, productId, techniqueId } from "./references.ts";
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
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import {
  type People,
  type ScheduleOptions,
  type Timeline,
  type Window,
  replan,
  schedule,
  validateTimeline,
} from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));

const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);

const present: readonly Window[] = [[-600, 0]];

function people(second = "Ben", ada: readonly Window[] = present, ben: readonly Window[] = present): People {
  return {
    assigned: new Map([
      ["a", "Ada"],
      ["b", second],
      ["serve", "Ada"],
    ]),
    available: new Map([
      ["Ada", ada],
      ["Ben", ben],
    ]),
  };
}

type Attention = "active" | "passive" | "intermittent";

function example(attention: Attention = "active", burners = 0) {
  const step = (id: string, kind: Attention) => ({
    id,
    kind: "op",
    technique: techniqueId(kind === "intermittent" ? "simmer" : "mix"),
    text: id,
    ...(burners > 0 ? { uses: ["heat"] } : {}),
    time: { attention: kind, duration: "2 min" },
  });

  const impl = Implementation.parse({
    id: "people-example",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    ...(burners > 0 ? { equipment: { heat: { type: equipmentId("burner") } } } : {}),
    nodes: [
      step("a", attention),
      step("b", "active"),
      {
        id: "serve",
        kind: "op",
        technique: techniqueId("serve"),
        text: "Serve",
        in: ["a", "b"],
        time: { attention: "active", duration: "1 min" },
      },
    ],
    outputs: { out: { from: "serve" } },
  });

  const lib = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
  const exp = expand(lib, impl.id);
  const opts: ScheduleOptions = {
    lexicon: {
      contentId: "people-example",
      techniques: new Map([[techniqueId("simmer"), { polling: { every: "1 min", cost: "15 s" } }]]),
    },
    ...(burners > 0
      ? {
          equipment: {
            registry,
            kitchen: resolveEquipment(
              EquipmentSnapshot.parse({
                format: "recipe-graph/2.0",
                id: "people-kitchen",
                name: "People kitchen",
                items: [{ type: equipmentId("burner"), count: burners }],
              }),
              registry,
            ),
          },
        }
      : {}),
  };

  // Obtain canonical loads, equipment bindings and poll times before editing placement.
  const original = schedule(exp, lib, opts);
  const first = original.tasks.find((t) => t.node === "a");
  if (first === undefined) throw new Error("Missing task a");

  const simultaneous: Timeline = {
    ...original,
    tasks: original.tasks.map((t) => (t.node === "b" ? { ...t, start: first.start, end: first.end } : t)),
  };

  const check = (assignments: People, timeline: Timeline = simultaneous) =>
    validateTimeline(exp, lib, timeline, { ...opts, people: assignments });

  const canonical = (timeline: Timeline, available: readonly Window[] = present) =>
    validateTimeline(exp, lib, timeline, { ...opts, available });

  return { original, simultaneous, first, check, canonical, exp, lib, opts };
}

describe("explicit person assignments", () => {
  it("allows simultaneous hands-on work by two available people", () => {
    const { check, first } = example();
    expect(first.load).toBe(100);
    expect(check(people())).toEqual([]);
  });

  it("keeps two pending hands-on steps together when their owners and both burners are free", () => {
    const { exp, lib, simultaneous, opts, check } = example("active", 2);
    const roster = people();
    const options = { ...opts, people: roster };
    const progress = { now: -180, done: [], running: [] };
    expect(check(roster)).toEqual([]);
    const next = replan(exp, lib, simultaneous, progress, options);
    expect(next.tasks).toMatchObject([
      { node: "a", start: -180, end: -60, assignment: { person: "Ada" } },
      { node: "b", start: -180, end: -60, assignment: { person: "Ben" } },
      { node: "serve", start: -60, end: 0, assignment: { person: "Ada" } },
    ]);
    expect(next.issues).toEqual([]);
    expect(check(roster, next)).toEqual([]);
    expect(replan(exp, lib, next, progress, options)).toEqual(next);
  });

  it("keeps Ben's planned overlap with Ada after she starts late", () => {
    const { exp, lib, simultaneous, opts, check } = example();
    const roster = people("Ben", present, [[-180, -60]]);
    const plan = {
      ...simultaneous,
      tasks: simultaneous.tasks.map((t) => (t.node === "a" ? { ...t, start: -240, end: -120 } : t)),
    };
    expect(check(roster, plan)).toEqual([]);
    const progress = { now: -180, done: [], running: [{ node: "a", start: -210 }] };
    const next = replan(exp, lib, plan, progress, { ...opts, people: roster });
    expect(next.tasks).toMatchObject([
      { node: "a", start: -210, end: -90 },
      { node: "b", start: -180, end: -60 },
      { node: "serve", start: -60, end: 0 },
    ]);
    expect(next.issues).toEqual([]);
    expect(check(roster, next)).toEqual([]);
  });

  it("preserves intermittent work and its checks while the other person is busy", () => {
    const { exp, lib, simultaneous, first, opts, check } = example("intermittent");
    const roster = people();
    const progress = { now: first.start, done: [], running: [{ node: "b", start: first.start }] };
    const next = replan(exp, lib, simultaneous, progress, { ...opts, people: roster });
    expect(next.tasks.find((t) => t.node === "a")).toMatchObject(first);
    expect(next.issues).toEqual([]);
    expect(check(roster, next)).toEqual([]);
  });

  it("does not create a new overlap when the first of two separate steps starts late", () => {
    const { exp, lib, original, opts } = example();
    const progress = { now: -180, done: [], running: [{ node: "b", start: -240 }] };
    const next = replan(exp, lib, original, progress, { ...opts, people: people("Ben", [], []) });
    expect(next.tasks).toMatchObject([
      { node: "b", start: -240, end: -120 },
      { node: "a", start: -120, end: 0 },
      { node: "serve", start: 0, end: 60 },
    ]);
    expect(next.issues).toEqual(["serve: ends 1 min after serving"]);
  });

  it("waits for both owners after a late start and reports the actual delay to serving", () => {
    const { exp, lib, simultaneous, opts, check } = example();
    const roster = people("Ben", [], []);
    const progress = { now: -150, done: [], running: [{ node: "a", start: -180 }] };
    const next = replan(exp, lib, simultaneous, progress, { ...opts, people: roster });
    expect(next.tasks).toMatchObject([
      { node: "a", start: -180, end: -60 },
      { node: "b", start: -150, end: -30 },
      { node: "serve", start: -30, end: 30 },
    ]);
    expect(next.issues).toEqual(["serve: ends 30 s after serving"]);
    expect(check(roster, next)).toEqual(["serve: ends after serving"]);
  });

  it("uses the solo times when either owner is busy, unavailable or unknown", () => {
    const { exp, lib, simultaneous, opts } = example();
    const progress = { now: -300, done: [], running: [] };
    const plan = {
      ...simultaneous,
      tasks: simultaneous.tasks.map((t) => (t.node === "serve" ? t : { ...t, start: -300, end: -180 })),
    };
    const solo = replan(exp, lib, plan, progress, opts);
    expect(solo.tasks).toMatchObject([
      { node: "a", start: -300, end: -180 },
      { node: "b", start: -180, end: -60 },
      { node: "serve", start: -60, end: 0 },
    ]);
    expect(solo.issues).toEqual([]);
    const serial = (roster: People) => {
      const next = replan(exp, lib, plan, progress, { ...opts, people: roster });
      expect(next.tasks).toMatchObject(solo.tasks);
      return next.issues;
    };
    const same = people("Ada");
    expect(serial(same)).toEqual([]);
    expect(serial({ ...same, assigned: new Map(same.assigned).set("serve", "Ben") })).toEqual([]);
    expect(serial(people("Ben", present, [[-180, -60]]))).toEqual([]);
    expect(serial(people("Casey"))).toEqual(["b: unknown person Casey"]);
    expect(replan(exp, lib, plan, progress, { ...opts, service: { people: people() } })).toEqual(solo);
  });

  it("keeps a single burner occupied across pending work by different owners", () => {
    const { exp, lib, simultaneous, opts } = example("active", 1);
    const progress = { now: -180, done: [], running: [] };
    const roster = people("Ben", [], []);
    const next = replan(exp, lib, simultaneous, progress, { ...opts, people: roster });
    expect(next.tasks).toMatchObject([
      { node: "a", start: -180, end: -60 },
      { node: "b", start: -60, end: 60 },
      { node: "serve", start: 60, end: 120 },
    ]);
    expect(next.issues).toEqual(["serve: ends 2 min after serving"]);
  });

  it("checks recorded simultaneous progress against the supplied owners while replanning pending work", () => {
    const { exp, lib, original, opts } = example();
    const progress = {
      now: -180,
      running: [],
      done: ["a", "b"].map((node) => ({ node, start: -300, end: -180 })),
    };
    const next = replan(exp, lib, original, progress, { ...opts, people: people() });
    expect(next.issues).toEqual([]);
    expect(next.tasks).toMatchObject([...progress.done, { node: "serve", start: -60, end: 0 }]);
    expect(replan(exp, lib, original, progress, { ...opts, people: people("Ada") }).issues).toEqual([
      "b: over-books Ada",
    ]);
    expect(replan(exp, lib, original, progress, opts).issues).toEqual(["b: over-books the cook or equipment"]);
  });

  it("keeps checking each person's work while a pending task lacks an owner", () => {
    const { exp, lib, original, opts, check } = example();
    const roster = people("Ben", present, [[-150, 0]]);
    const assigned = new Map(roster.assigned);
    assigned.delete("serve");
    const partial = { ...roster, assigned };
    const done = ["a", "b"].map((node) => ({ node, start: -300, end: -180 }));
    const next = replan(exp, lib, original, { now: -180, running: [], done }, { ...opts, people: partial });
    expect(next.tasks).toMatchObject([
      { ...done[0], assignment: { person: "Ada" } },
      { ...done[1], assignment: { person: "Ben", unavailable: true } },
      { node: "serve", start: -60, end: 0 },
    ]);
    expect(next.tasks.at(-1)?.assignment).toBeUndefined();
    const issues = ["serve: no person assigned", "Ben: b: needs the cook, but runs outside the availability windows"];
    expect(next.issues).toEqual(issues);
    expect(check(partial, next)).toEqual(issues);
  });

  it("names the person whose hands are double-booked", () => {
    const { check } = example();
    expect(check(people("Ada"))).toEqual(["b: over-books Ada"]);
  });

  it("checks shared work at the saved times when an incomplete Cook changes owners", () => {
    const { exp, lib, simultaneous, opts, check } = example();
    const edited = { ...simultaneous, tasks: simultaneous.tasks.filter((t) => t.node !== "serve") };
    const progress = { now: 0, done: [], running: [] };
    const together = replan(exp, lib, edited, progress, { ...opts, people: people("Ada") });
    expect(together.issues).toEqual(["serve: missing task", "b: over-books Ada"]);
    expect(check(people("Ada"), together)).toEqual(together.issues);
    const split = replan(exp, lib, together, progress, { ...opts, people: people() });
    expect(split.issues).toEqual(["serve: missing task"]);
    expect(check(people(), split)).toEqual(split.issues);

    const saved = JSON.parse(JSON.stringify(together)) as Timeline;
    const remaining = { ...saved, tasks: saved.tasks.filter((t) => t.node !== "a") };
    const single = replan(exp, lib, remaining, progress, { ...opts, people: people() });
    expect(single.tasks).toMatchObject([{ node: "b", assignment: { person: "Ben" } }]);
    expect(new Set(single.issues)).toEqual(new Set(["serve: missing task", "a: missing task"]));
  });

  it("clears a roster member's conflict after both of their tasks are removed", () => {
    const step = (id: string, inputs: string[] = []) => ({
      id,
      kind: "op",
      text: id,
      technique: techniqueId("mix"),
      in: inputs,
      time: { attention: "active", duration: "1 min" },
    });
    const impl = Implementation.parse({
      id: "shared-blend",
      params: {},
      produces: [{ port: "out", product: productId("water") }],
      nodes: [step("a"), step("b"), step("blend", ["a", "b"]), step("serve", ["blend"])],
      outputs: { out: { from: "serve" } },
    });
    const lib = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(lib, impl.id);
    const opts = {
      people: {
        ...people("Ada"),
        assigned: new Map([
          ["a", "Ada"],
          ["b", "Ada"],
          ["blend", "Ben"],
          ["serve", "Ben"],
        ]),
      },
    };
    const plan = schedule(exp, lib);
    const edited = {
      ...plan,
      tasks: plan.tasks
        .filter((t) => t.node !== "serve")
        .map((t) => (t.node === "blend" ? t : { ...t, start: -180, end: -120 })),
    };
    const progress = { now: 0, done: [], running: [] };
    const together = replan(exp, lib, edited, progress, opts);
    expect(together.issues).toEqual(["serve: missing task", "b: over-books Ada"]);
    const unrelated = "b: over-books a different resource";
    const remaining = {
      ...together,
      tasks: together.tasks.filter((t) => t.node === "blend"),
      issues: [...together.issues, unrelated],
    };
    const next = replan(exp, lib, remaining, progress, opts);
    expect(next.tasks).toMatchObject([{ node: "blend", assignment: { person: "Ben" } }]);
    expect(new Set(next.issues)).toEqual(new Set([...validateTimeline(exp, lib, next, opts), unrelated]));
  });

  it("replaces anonymous availability problems when an incomplete Cook gains owners", () => {
    const { exp, lib, original, opts } = example();
    const edited = { ...original, tasks: original.tasks.filter((t) => t.node !== "serve") };
    const progress = { now: 0, done: [], running: [] };
    const limited = { ...opts, available: [[-100, 0]] as const };
    const empty = { assigned: new Map(), available: new Map() };
    const unassigned = replan(exp, lib, edited, progress, { ...limited, people: empty });
    const problem = "needs the cook, but runs outside the availability windows";
    expect(unassigned.issues).toContain(`a: ${problem}`);
    const named = replan(exp, lib, unassigned, progress, { ...limited, people: people() });
    expect(new Set(named.issues)).toEqual(new Set(["serve: missing task", `Ada: a: ${problem}`, `Ben: b: ${problem}`]));
    expect(validateTimeline(exp, lib, named, { ...limited, people: people() })).toEqual(named.issues);
  });

  it("allows one person to work during a passive step", () => {
    const { check, first } = example("passive");
    expect(first.load).toBe(0);
    expect(check(people("Ada"))).toEqual([]);
  });

  it("allows a safe passive step across a gap when its owner is present at both ends", () => {
    const { check, first } = example("passive");
    const available: readonly Window[] = [
      [-600, first.start + 10],
      [first.end - 10, 0],
    ];
    expect(check(people("Ben", available))).toEqual([]);
  });

  it("charges intermittent attention to the assigned person", () => {
    const { check, first } = example("intermittent");
    expect(first.load).toBe(25);
    expect(first.polls).toHaveLength(2);
    expect(check(people())).toEqual([]);
    expect(check(people("Ada"))).toEqual(["b: over-books Ada"]);
  });

  it("reports when the person responsible for polling becomes unavailable", () => {
    const { check, first } = example("intermittent");
    const available: readonly Window[] = [
      [-600, first.start + 10],
      [first.end - 10, 0],
    ];
    expect(check(people("Ben", available))).toEqual([
      "Ada: a: needs the cook, but runs outside the availability windows",
    ]);
  });

  it("checks each person's availability independently", () => {
    const { check, first } = example();
    expect(check(people("Ben", present, [[-600, first.end - 1]]))).toEqual([
      "Ben: b: needs the cook, but runs outside the availability windows",
    ]);
  });

  it("keeps a single burner shared between people", () => {
    const { check, first } = example("active", 1);
    expect(first.resources).toContain(equipmentId("burner"));
    expect(check(people())).toEqual([`b: over-books the ${equipmentId("burner")}`]);
  });

  it.each(["a", "b"])("clears a burner conflict when task %s is removed from an incomplete plan", (node) => {
    const { exp, lib, simultaneous, opts } = example("active", 1);
    const options = { ...opts, people: people() };
    const progress = { now: 0, done: [], running: [] };
    const edited = { ...simultaneous, tasks: simultaneous.tasks.filter((t) => t.node !== "serve") };
    const shared = replan(exp, lib, edited, progress, options);
    expect(shared.issues).toEqual(["serve: missing task", `b: over-books the ${equipmentId("burner")}`]);
    const unrelated = `b: over-books the ${equipmentId("oven")}`;
    const deleted = {
      ...shared,
      tasks: shared.tasks.filter((task) => task.node !== node),
      issues: [...shared.issues, unrelated],
    };
    const next = replan(exp, lib, deleted, progress, options);
    expect(new Set(next.issues)).toEqual(new Set(["serve: missing task", `${node}: missing task`, unrelated]));
  });

  it("reports a shared burner conflict even before its two users are assigned", () => {
    const { check } = example("active", 1);
    expect(check({ ...people(), assigned: new Map([["serve", "Ada"]]) })).toEqual([
      "b: no person assigned",
      "a: no person assigned",
      `b: over-books the ${equipmentId("burner")}`,
    ]);
  });

  it("allows simultaneous use when two burners are available", () => {
    const { check, first } = example("active", 2);
    expect(first.resources).toContain(equipmentId("burner"));
    expect(check(people())).toEqual([]);
  });

  it("keeps equipment occupied during passive work", () => {
    const { check } = example("passive", 1);
    expect(check(people())).toEqual([`b: over-books the ${equipmentId("burner")}`]);
  });

  it("preserves dependencies across people", () => {
    const { check, simultaneous, first } = example();
    const early: Timeline = {
      ...simultaneous,
      tasks: simultaneous.tasks.map((t) =>
        t.node === "serve" ? { ...t, start: first.start - 60, end: first.start } : t,
      ),
    };
    expect(check(people(), early)).toEqual(["serve starts before a ends", "serve starts before b ends"]);
  });

  it("rejects missing assignments and unknown people", () => {
    const { check } = example();
    const assigned = new Map(people().assigned);
    assigned.delete("b");
    expect(check({ ...people(), assigned })).toEqual(["b: no person assigned"]);
    expect(check(people("Casey"))).toEqual(["b: unknown person Casey"]);
  });

  it("matches canonical one-person validation for a feasible timeline", () => {
    const { original, check, canonical } = example();
    expect(canonical(original)).toEqual([]);
    expect(check(people("Ada"), original)).toEqual(canonical(original));
  });

  it("matches canonical one-person rejection and identifies the overloaded person", () => {
    const { simultaneous, check, canonical } = example();
    expect(canonical(simultaneous)).toEqual(["b: over-books the cook or equipment"]);
    expect(check(people("Ada"))).toEqual(["b: over-books Ada"]);
  });

  it("returns identical one-person dependency violations", () => {
    const { original, check, canonical } = example();
    const early: Timeline = {
      ...original,
      tasks: original.tasks.map((t) => (t.node === "serve" ? { ...t, start: -420, end: -360 } : t)),
    };
    expect(canonical(early)).toEqual(["serve starts before a ends", "serve starts before b ends"]);
    expect(check(people("Ada"), early)).toEqual(canonical(early));
  });

  it("matches canonical one-person availability rejection", () => {
    const { original, check, canonical } = example();
    const available: readonly Window[] = [[-60, 0]];
    const expected = canonical(original, available);
    expect(expected).toHaveLength(2);
    expect(check(people("Ada", available), original)).toEqual(expected.map((issue) => `Ada: ${issue}`));
  });
});

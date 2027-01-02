import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  Implementation,
  EquipmentSnapshot,
  EquipmentTypes,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import {
  type Timeline,
  schedule,
  validateTimeline,
  replan,
  startPrerequisites,
  stationDataOf,
} from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);
const equipment = { kitchen, registry };

const cleans = (tl: ReturnType<typeof schedule>) => tl.tasks.filter((t) => t.kind === "clean");
const wrongCleanings = [
  { kind: "preheat", target: equipmentId("whisk") },
  { kind: "clean", target: equipmentId("bowl") },
] as const;

describe("inferred cleaning steps (#348)", () => {
  it("washes the whisk between the buttermilk's whisking and the dry mix's (pancakes, one whisk)", () => {
    const exp = expand(lib, "pancakes-dairy-free");
    const tl = schedule(exp, lib, { equipment });
    const wash = cleans(tl);
    expect(wash.map((t) => t.node)).toEqual([`clean@${equipmentId("whisk")}`]);
    const [w] = wash;
    expect(w).toMatchObject({
      kind: "clean",
      target: equipmentId("whisk"),
      load: 100,
      resources: ["cook", equipmentId("whisk")],
    });
    // The type's `clean` time, "~30 s".
    expect(w!.end - w!.start).toBe(30);
    // It sits between the two uses: the step before it ends by its start, and a step after it starts at or after its end.
    const whisks = tl.tasks.filter((t) => t.resources.includes(equipmentId("whisk")) && t !== w);
    expect(whisks.some((t) => t.end <= w!.start)).toBe(true);
    expect(whisks.some((t) => t.start >= w!.end)).toBe(true);
    expect(tl.issues.filter((i) => /over-books|starts before/.test(i))).toEqual([]);
    expect(validateTimeline(exp, lib, tl, { equipment })).toEqual(
      tl.issues.filter((i) => !i.startsWith("doesn't fit")),
    );
  });

  it("does not store an output that only the whisk cleaning waits for (#141)", () => {
    const step = (text: string, attention: string, duration: string) => ({
      technique: techniqueId("mix"),
      text,
      time: { attention, duration },
    });
    const op = (id: string, attention: string, duration: string, extra: object = {}) => ({
      id,
      kind: "op",
      ...step(id, attention, duration),
      ...extra,
    });
    const impl = Implementation.parse({
      id: "whisking",
      params: {},
      produces: [{ port: "out", product: productId("water") }],
      equipment: { before: { type: equipmentId("whisk") }, after: { type: equipmentId("whisk") } },
      nodes: [
        op("make", "active", "10 min", {
          uses: ["before"],
          storage: [
            {
              condition: "fridge",
              max: "3 d",
              enter: step("chill", "active", "1 h"),
              exit: step("warm", "active", "30 min"),
            },
          ],
        }),
        op("rest", "passive", "3 h", { in: ["make"] }),
        op("finish", "active", "10 min", { uses: ["after"], in: ["rest"] }),
      ],
      outputs: { out: { from: "finish" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(lib, impl.id);
    const opts = {
      equipment,
      available: [
        [-12000, -11400],
        [-630, 0],
      ] as const,
    };
    const tl = schedule(exp, lib, opts);
    expect(cleans(tl)[0]?.start).toBe(-630);
    expect(tl.tasks.find((t) => t.node === "make")?.stored).toBeUndefined();
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    expect(replan(exp, lib, tl, { now: -13000, done: [], running: [] }, opts).tasks).toEqual(tl.tasks);
  });

  it("reports a missing whisk cleaning when a timeline is edited by hand", () => {
    const exp = expand(lib, "pancakes-dairy-free");
    const tl = schedule(exp, lib, { equipment });
    const node = `clean@${equipmentId("whisk")}`;
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== node) };
    const missing = `${node}: missing cleaning step`;
    expect(validateTimeline(exp, lib, edited, { equipment })).toEqual([missing]);
    const progress = { now: tl.tasks[0]!.start, done: [], running: [] };
    const next = replan(exp, lib, edited, progress, { equipment });
    expect(next.issues).toContain(missing);
    expect(next.tasks).toEqual(edited.tasks);

    const late = edited.tasks.map((t) => (t.node === "cook" ? { ...t, end: 60 } : t));
    expect(validateTimeline(exp, lib, { ...edited, tasks: late }, { equipment })).toEqual([
      missing,
      "cook: ends after serving",
    ]);
  });

  it.each(wrongCleanings)("keeps the whisk cleaning separate from $kind on $target at its ID", (action) => {
    const exp = expand(lib, "pancakes-dairy-free");
    const tl = schedule(exp, lib, { equipment });
    const node = `clean@${equipmentId("whisk")}`;
    const tasks = tl.tasks.map((t) => (t.node === node ? { ...t, ...action } : t));
    const edited = { ...tl, tasks };
    const missing = `${node}#2: missing cleaning step`;
    expect(validateTimeline(exp, lib, edited, { equipment })).toEqual([missing]);
    const required = startPrerequisites(exp, lib, edited, { equipment });
    expect(required.get("wet")).toContain(`${node}#2`);
    expect(required.get(node)).toEqual([]);
    const next = replan(exp, lib, edited, { now: 0, done: [], running: [] }, { equipment });
    expect(next.issues).toContain(missing);
    expect(next.tasks).toEqual(tasks);

    // Repair the occupied ID while a separate recipe task is still missing.
    const unrelated = [node + "#2: missing task for tray", node + "#3: missing cleaning step"];
    const repaired = {
      ...next,
      issues: [...next.issues, ...unrelated],
      tasks: tl.tasks.filter((t) => t.node !== "buttermilk/combine"),
    };
    expect(replan(exp, lib, repaired, { now: 0, done: [], running: [] }, { equipment }).issues).toEqual([
      ...tl.issues,
      ...unrelated,
      "buttermilk/combine: missing task",
    ]);
  });

  it.each(["buttermilk/combine", "clean@" + equipmentId("whisk")])(
    "clears only the repaired step's warning after restoring %s",
    (restored) => {
      const exp = expand(lib, "pancakes-dairy-free");
      const tl = schedule(exp, lib, { equipment });
      const progress = { now: tl.tasks[0]!.start, done: [], running: [] };
      const mix = "buttermilk/combine";
      const whisk = "clean@" + equipmentId("whisk");
      const unrelated = [mix + ": missing task for tray", "other: missing task", "clean@other: missing cleaning step"];
      const edited = { ...tl, issues: unrelated, tasks: tl.tasks.filter((t) => t.node !== mix && t.node !== whisk) };
      const next = replan(exp, lib, edited, progress, { equipment });
      const missingMix = mix + ": missing task";
      const missingWhisk = whisk + ": missing cleaning step";
      expect(next.issues).toEqual([...unrelated, missingWhisk, missingMix]);

      const tasks = tl.tasks.filter((t) => t.node !== (restored === mix ? whisk : mix));
      const repaired = replan(exp, lib, { ...next, tasks }, progress, { equipment });
      expect(repaired.issues).toEqual([...unrelated, restored === mix ? missingWhisk : missingMix]);
      expect(repaired.tasks).toEqual(tasks);
    },
  );

  it("keeps the fall dinner's other warnings when one of two missing cleanings is restored", () => {
    const exp = expand(lib, "menu-fall-dinner");
    const tl = schedule(exp, lib, { equipment });
    const progress = { now: tl.tasks[0]!.start, done: [], running: [] };
    const [first, second] = cleans(tl);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t !== first && t !== second) };
    const next = replan(exp, lib, edited, progress, { equipment });
    expect(next.issues).toContain(first!.node + ": missing cleaning step");
    expect(next.issues).toContain(second!.node + ": missing cleaning step");
    const tasks = tl.tasks.filter((t) => t !== second);
    const repaired = replan(exp, lib, { ...next, tasks }, progress, { equipment });
    expect(repaired.issues).toEqual([...tl.issues, second!.node + ": missing cleaning step"]);
  });

  function whisking(base: object = {}, a: object = {}) {
    const whisk = { type: equipmentId("whisk") };
    const mix = (id: string, duration: string, extra: object = {}) => ({
      id,
      kind: "op",
      technique: techniqueId("mix"),
      text: id,
      time: { attention: "active", duration },
      ...extra,
    });
    const impl = Implementation.parse({
      id: "whisking",
      produces: ["a", "b"].map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { a: whisk, b: whisk },
      nodes: [
        mix("base", "60 s", base),
        mix("a", "60 s", { in: ["base"], uses: ["a"], storage: [{ condition: "fridge", max: "24 h" }], ...a }),
        mix("b", "90 s", { in: ["base"], uses: ["b"], storage: [{ max: "24 h" }] }),
      ],
      outputs: { a: { from: "a" }, b: { from: "b" } },
    });
    const library = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(library, impl.id);
    // Only a fits in the last window. Making it early with base orders the two whisk uses.
    const opts = {
      equipment,
      available: [
        [-5 * 3600, -4 * 3600],
        [-60, 0],
      ] as const,
    };
    const node = "clean@" + equipmentId("whisk");
    return { exp, library, opts, node };
  }

  it("checks a cleaning introduced by making a whole sub-recipe ahead", () => {
    const { exp, library, opts, node } = whisking();
    const tl = schedule(exp, library, opts);
    expect(tl.cleaningVariant).toBe("whole");
    expect(cleans(tl).map((t) => t.node)).toEqual([node]);
    expect(validateTimeline(exp, library, tl, opts)).toEqual([]);
    const progress = { now: tl.tasks[0]!.start, done: [], running: [] };
    const required = startPrerequisites(exp, library, tl, opts);
    expect(required.get(node)).toEqual(["a"]);
    expect(required.get("b")).toEqual(["base", node]);
    expect(replan(exp, library, tl, progress, opts).tasks).toEqual(tl.tasks);

    const late = tl.tasks.map((t) => (t.node === node ? { ...t, end: t.end + 1 } : t));
    expect(validateTimeline(exp, library, { ...tl, tasks: late }, opts)).toContain("b starts before " + node + " ends");
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== node) };
    expect(validateTimeline(exp, library, edited, opts)).toEqual([node + ": missing cleaning step"]);
    for (const action of wrongCleanings) {
      const tasks = tl.tasks.map((t) => (t.node === node ? { ...t, ...action } : t));
      const occupied = { ...tl, tasks };
      const missing = node + "#2: missing cleaning step";
      expect.soft(validateTimeline(exp, library, occupied, opts)).toEqual([missing]);
      expect(startPrerequisites(exp, library, occupied, opts).get("b")).toEqual(["base", node + "#2"]);
      expect(replan(exp, library, occupied, progress, opts)).toMatchObject({
        cleaningVariant: "whole",
        tasks,
        issues: [missing],
      });
    }
    const next = replan(exp, library, edited, progress, opts);
    expect(next.cleaningVariant).toBe(tl.cleaningVariant);
    expect(next.issues).toEqual([node + ": missing cleaning step"]);
    expect(next.tasks).toEqual(edited.tasks);
    expect(startPrerequisites(exp, library, next, opts).get("b")).toEqual(["base", node]);
  });

  function reassignment() {
    const { exp, library, opts, node } = whisking({ storage: [{ max: "24 h" }] }, { place: "counter" });
    const stations = stationDataOf(read(join(ref, "stations.json")));
    const places = new Map([["counter", "counter"]]);
    const options = (owner: string) => {
      const people = {
        assigned: new Map([
          ["base", "B"],
          ["a", owner],
          ["b", "B"],
          [node, "B"],
        ]),
        available: new Map([
          ["A", [[-18000, -14400]]],
          ["B", []],
        ] as const),
      };
      return { ...opts, stations, service: { places, people }, people };
    };
    const progress = { now: -15000, done: [{ node: "base", start: -15060, end: -15000 }], running: [] };
    return { exp, library, node, progress, early: options("A"), anytime: options("B") };
  }

  it("keeps recorded work when a new owner would have needed a different placement with a cleaning", () => {
    const { exp, library, early, anytime, progress } = reassignment();
    const tl = structuredClone(schedule(exp, library, anytime));
    expect(tl.tasks.map((task) => task.node)).toEqual(["base", "b", "a"]);
    expect(tl.cleaningVariant).toBe("initial");
    const next = replan(exp, library, tl, progress, early);
    expect(next.tasks[0]).toMatchObject(progress.done[0]!);
    expect(next.cleaningVariant).toBe(tl.cleaningVariant);
    expect(next.issues).toEqual(["A: a: needs the cook, but runs outside the availability windows"]);
    expect(cleans(next)).toEqual([]);
    expect(startPrerequisites(exp, library, next, early).get("b")).toEqual(["base"]);
    expect(validateTimeline(exp, library, next, early)).toEqual(next.issues);
  });

  it("keeps a planned whisk cleaning and its dependencies after switching to an unrestricted owner", () => {
    const { exp, library, node, early, anytime, progress } = reassignment();
    const tl = JSON.parse(JSON.stringify(schedule(exp, library, early))) as Timeline;
    expect(cleans(tl).map((t) => t.node)).toEqual([node]);
    const next = replan(exp, library, tl, progress, anytime);
    expect(next.tasks[0]).toMatchObject(progress.done[0]!);
    expect(next.cleaningVariant).toBe(tl.cleaningVariant);
    expect(startPrerequisites(exp, library, next, anytime).get("b")).toEqual(["base", node]);
    expect(validateTimeline(exp, library, next, anytime)).toEqual([]);
    const edited = { ...next, tasks: next.tasks.filter((t) => t.node !== node) };
    expect(validateTimeline(exp, library, edited, anytime)).toEqual([node + ": missing cleaning step"]);
    expect(replan(exp, library, edited, progress, anytime).issues).toEqual([node + ": missing cleaning step"]);
    expect(startPrerequisites(exp, library, edited, anytime).get("b")).toEqual(["base", node]);
  });

  it("recovers the previous service bindings on an older timeline before projecting the new owner", () => {
    const { exp, library, node, early, anytime, progress } = reassignment();
    const { cleaningVariant: _first, ...split } = schedule(exp, library, anytime);
    const fresh = replan(exp, library, split, progress, early);
    expect(fresh.tasks[0]).toMatchObject(progress.done[0]!);
    expect(fresh.cleaningVariant).toBe("initial");
    expect(startPrerequisites(exp, library, fresh, early).get("b")).toEqual(["base"]);

    // Even with the cleaning itself deleted, the saved owner identifies the earlier placement.
    const { cleaningVariant: _second, ...whole } = schedule(exp, library, early);
    const edited = { ...whole, tasks: whole.tasks.filter((t) => t.node !== node) };
    const next = replan(exp, library, edited, progress, anytime);
    expect(next.issues).toContain(node + ": missing cleaning step");
    expect(next.cleaningVariant).toBe("whole");
    expect(startPrerequisites(exp, library, next, anytime).get("b")).toEqual(["base", node]);
  });

  it("ignores an impossible variant or one that excludes a saved cleaning", () => {
    const { exp, library, node, early, anytime, progress } = reassignment();
    const tl = schedule(exp, library, early);
    for (const cleaningVariant of ["kept", "initial"] as const) {
      // This recipe has no longer storage limit to try. Only the whole placement has the whisk cleaning.
      const saved = { ...tl, cleaningVariant };
      const next = replan(exp, library, saved, progress, anytime);
      expect(next.cleaningVariant).toBe("whole");
      expect(startPrerequisites(exp, library, next, anytime).get("b")).toEqual(["base", node]);
    }
  });

  it.each(wrongCleanings)("does not select a different placement because $kind on $target uses its ID", (action) => {
    const { exp, library, node, early, anytime } = reassignment();
    const tl = schedule(exp, library, anytime);
    const [clean] = cleans(schedule(exp, library, early));
    expect(tl.cleaningVariant).toBe("initial");
    expect(clean?.node).toBe(node);
    const edited = { ...tl, tasks: [...tl.tasks, { ...clean!, ...action }] };
    expect(startPrerequisites(exp, library, edited, anytime).get("b")).toEqual(["base"]);
  });

  it("still requires a renamed whisk cleaning when the previous owner leaves", () => {
    const { exp, library, node, early, anytime, progress } = reassignment();
    const tl = schedule(exp, library, early);
    const renamed = node + "#9";
    const edited = { ...tl, tasks: tl.tasks.map((t) => (t.node === node ? { ...t, node: renamed } : t)) };
    anytime.people.available.delete("A");
    anytime.people.assigned.set(renamed, "B");
    const next = replan(exp, library, edited, progress, anytime);
    expect(next.cleaningVariant).toBe("whole");
    expect(next.issues).toEqual([node + ": missing cleaning step"]);
    expect(validateTimeline(exp, library, next, anytime)).toEqual(next.issues);
    expect(startPrerequisites(exp, library, next, anytime).get("b")).toEqual(["base", node]);
    expect(cleans(next).map((t) => t.node)).toEqual([renamed]);
  });

  it("keeps the two chef's knife cleanings with their original uses when replaying jelly of quail", () => {
    const exp = expand(lib, "jelly-of-quail-fat-duck");
    const opts = { equipment, lexicon: loadLexicon(), stations: stationDataOf(read(join(ref, "stations.json"))) };
    const tl = schedule(exp, lib, opts);
    const knife = "clean@" + equipmentId("chef-knife");
    const required = startPrerequisites(exp, lib, tl, opts);
    expect(required.get("jelly/slice_shallots")).toContain(knife);
    expect(required.get("toast")).toContain(knife + "#2");
    expect(validateTimeline(exp, lib, tl, opts).filter((issue) => !tl.issues.includes(issue))).toEqual([]);
    const progress = { now: tl.tasks[0]!.start, done: [], running: [] };
    expect(replan(exp, lib, tl, progress, opts).tasks).toEqual(tl.tasks);
  });

  it("adds none without a kitchen: nothing says how many items there are", () => {
    const tl = schedule(expand(lib, "pancakes-dairy-free"), lib);
    expect(cleans(tl)).toEqual([]);
    expect(tl.cleaningVariant).toBeUndefined();
  });

  it("never lets the cook wash while doing other hands-on work, in any fixture", () => {
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const tl = schedule(expand(lib, impl.id), lib, { equipment });
      const busy = tl.tasks.filter((t) => t.load === 100 && t.end > t.start);
      for (const a of cleans(tl))
        for (const b of busy)
          if (a !== b) expect(a.end <= b.start || b.end <= a.start, `${impl.id}: ${a.node} / ${b.node}`).toBe(true);
    }
  });
});

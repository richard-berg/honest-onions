// Target: packages/engines/test/replan.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Progress, type Task, type Timeline, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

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

// Roasted beets is one chain: preheat, roast (1 h), cool (30 min), peel, cut, served at 0.
const exp = expand(lib, "beets-roasted-whole");
const plan = schedule(exp, lib, { equipment });
const times = (tl: Timeline) => tl.tasks.map((t) => [t.node, t.start, t.end]);
const asDone = (t: Task, late = 0) => ({ node: t.node, start: t.start, end: t.end + late });
const task = (node: string) => plan.tasks.find((t) => t.node === node)!;
const run = (progress: Progress) => replan(exp, lib, plan, progress, { equipment });

describe("replan (#173): the rest of a Cook, from now", () => {
  it("starts from the planned chain these tests assume", () => {
    expect(times(plan)).toEqual([
      ["preheat@oven", -6780, -5880],
      ["roast", -5880, -2280],
      ["cool", -2280, -480],
      ["peel", -480, -180],
      ["cut", -180, 0],
    ]);
  });

  it("on time, nothing moves and nothing is late", () => {
    const tl = run({ now: -5880, done: [asDone(task("preheat@oven"))], running: [] });
    expect(times(tl)).toEqual(times(plan));
    expect(tl.issues).toEqual([]);
    expect(tl.mode).toBe(plan.mode);
  });

  it("before anything starts, a step isn't pulled earlier than planned", () => {
    expect(times(run({ now: -20000, done: [], running: [] }))).toEqual(times(plan));
  });

  it("a step that finished 10 min late pushes the rest, and names the output that is now late", () => {
    const tl = run({
      now: -1680,
      done: [asDone(task("preheat@oven")), asDone(task("roast"), 600)],
      running: [],
    });
    expect(times(tl)).toEqual([
      ["preheat@oven", -6780, -5880],
      ["roast", -5880, -1680],
      ["cool", -1680, 120],
      ["peel", 120, 420],
      ["cut", 420, 600],
    ]);
    expect(tl.issues).toEqual(["cut: ends 10 min after serving"]);
  });

  it("a step still running past its planned end ends now, and keeps its start", () => {
    const tl = run({
      now: -1680,
      done: [asDone(task("preheat@oven"))],
      running: [{ node: "roast", start: -5880 }],
    });
    expect(times(tl)).toContainEqual(["roast", -5880, -1680]);
    expect(times(tl)).toContainEqual(["cool", -1680, 120]);
    expect(tl.issues).toEqual(["cut: ends 10 min after serving"]);
  });

  it("a running step that started late keeps its duration", () => {
    const tl = run({
      now: -5000,
      done: [asDone(task("preheat@oven"))],
      running: [{ node: "roast", start: -5280 }],
    });
    expect(times(tl)).toContainEqual(["roast", -5280, -1680]);
    expect(times(tl)).toContainEqual(["cut", 420, 600]);
  });

  it("a preheat not yet started moves to now, and the roast waits for it", () => {
    const tl = run({ now: -6180, done: [], running: [] });
    expect(times(tl)).toEqual([
      ["preheat@oven", -6180, -5280],
      ["roast", -5280, -1680],
      ["cool", -1680, 120],
      ["peel", 120, 420],
      ["cut", 420, 600],
    ]);
  });

  it("keeps everything about a task but its times", () => {
    const tl = run({ now: -6180, done: [], running: [] });
    const strip = (t: Task) => ({ ...t, start: 0, end: 0 });
    expect(tl.tasks.map(strip)).toEqual(plan.tasks.map(strip));
  });

  it("never over-books the cook or equipment, or starts a step before what it draws", () => {
    const broken = (issues: readonly string[]) => issues.filter((i) => /starts before|over-books|isn't heated/.test(i));
    let checked = 0;
    for (const id of ["pancakes-dairy-free", "spaghetti-carbonara-bacon", "rhubarb-fool", "pie-shell-cocoa-crumb"]) {
      const x = expand(lib, id);
      const before = schedule(x, lib, { equipment });
      if (broken(validateTimeline(x, lib, before, { equipment })).length) continue;
      // Each hands-on step in turn finishes 10 min late, with everything that ended by then done as planned.
      for (const late of before.tasks.filter((t) => t.load > 0)) {
        const now = late.end + 600;
        const done = before.tasks
          .filter((t) => t !== late && t.start < late.end && t.end <= late.end)
          .map((t) => asDone(t));
        const running = before.tasks
          .filter((t) => t !== late && t.start < late.end && t.end > late.end)
          .map((t) => ({ node: t.node, start: t.start }));
        const after = replan(x, lib, before, { now, done: [...done, asDone(late, 600)], running }, { equipment });
        const fixed = new Set([...done.map((d) => d.node), late.node, ...running.map((r) => r.node)]);
        for (const t of after.tasks) if (!fixed.has(t.node)) expect(t.start).toBeGreaterThanOrEqual(now);
        expect(broken(after.issues)).toEqual([]);
        expect(after.tasks).toHaveLength(before.tasks.length);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
});

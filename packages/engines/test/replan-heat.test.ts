import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EquipmentSnapshot, EquipmentTypes, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Progress, type Timeline, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

const ref = join(import.meta.dirname, "../../reference-data");
const read = (path: string) => parseStrictJson(readFileSync(join(ref, path), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read("equipment-types.json")).equipment_types);
const apartment = EquipmentSnapshot.parse(read("kitchens/typical-us-apartment.json"));
const minute = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;

function equipment(count = 1, holds = 2) {
  const items = apartment.items.map((item) => (item.type === "oven" ? { ...item, count, holds } : item));
  return { kitchen: resolveEquipment({ ...apartment, items }, registry), registry };
}

function recipe(impl: Implementation) {
  const lib = buildLibrary([
    { format: "recipe-graph/1.0", products: [{ id: "water", name: "Water" }], implementations: [impl] },
  ]);
  return { lib, exp: expand(lib, impl.id) };
}

const op = (id: string, technique: string, attention: string, duration: string) => ({
  id,
  kind: "op",
  technique,
  text: id,
  time: { attention, duration },
});
const bake = (id: string, temp: string, duration: string) => ({
  ...op(id, "bake", "passive", duration),
  in: ["prep"],
  uses: ["oven", `sheet_${id}`],
  settings: { oven: temp },
});

/** Two bakes after one prep, with the preheats inferred by the scheduler (#26). */
function twoBakes(temp: string, prep: string, ovens = equipment()) {
  const opts = { equipment: ovens };
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "two-bakes",
      produces: [{ port: "out", product: "water" }],
      params: {},
      equipment: {
        oven: { type: "oven" },
        sheet_a: { type: "rimmed-baking-sheet" },
        sheet_b: { type: "rimmed-baking-sheet" },
      },
      nodes: [
        op("prep", "mix", "active", prep),
        bake("a", "350 [degF]", "30 min"),
        bake("b", temp, "20 min"),
        { ...op("serve", "serve", "active", "1 min"), in: ["a", "b"] },
      ],
      outputs: { out: { from: "serve" } },
    }),
  );
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const a = task(plan, "a");
  const b = task(plan, "b");
  const [first, second] = a.start < b.start ? [a, b] : [b, a];
  const run = (progress: Progress) => {
    const tl = replan(exp, lib, plan, progress, opts);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual(["serve: ends after serving"]);
    return { tl, early: task(tl, first.node), late: task(tl, second.node) };
  };
  return { plan, first, run };
}

function lateBake(temp: string, holds = 2) {
  const { plan, first, run } = twoBakes(temp, "10 min", equipment(1, holds));
  const now = first.start + 10 * minute;
  const done = [task(plan, "prep"), task(plan, "preheat@oven")];
  const result = run({ now, done, running: [{ node: first.node, start: now }] });
  expect(result.early).toMatchObject({ start: now, end: first.end + 10 * minute });
  return result;
}

describe("replan with oven temperatures and racks", () => {
  it("waits for the running bake before changing temperature and finishes preheating before baking", () => {
    const { tl, early, late } = lateBake("450 [degF]");
    const change = task(tl, "preheat@oven#2");
    expect(change.start).toBe(early.end);
    expect(change.end).toBe(change.start + 15 * minute);
    expect(late.start).toBe(change.end);
    expect(tl.issues).toEqual(["serve: ends 10 min after serving"]);
  });

  it("keeps the first temperature until its bake finishes even when prep outlasts the first preheat", () => {
    const { plan, run } = twoBakes("450 [degF]", "30 min");
    const now = task(plan, "preheat@oven#2").start;
    const { tl, early, late } = run({ now, done: [], running: [] });
    expect(task(tl, "prep")).toMatchObject({ start: now, end: now + 30 * minute });
    expect(task(tl, "preheat@oven")).toMatchObject({ start: now, end: now + 15 * minute });
    expect(early.start).toBe(now + 30 * minute);
    const change = task(tl, "preheat@oven#2");
    expect(change).toMatchObject({ start: early.end, end: early.end + 15 * minute });
    expect(late.start).toBe(change.end);
  });

  it("waits for the only rack even when the temperature stays the same", () => {
    const { early, late } = lateBake("350 [degF]", 1);
    expect(late.start).toBe(early.end);
  });

  it("shares both racks at one temperature after a single preheat", () => {
    const { tl, early, late } = lateBake("350 [degF]");
    expect(tl.tasks.filter((t) => t.inferred)).toHaveLength(1);
    expect(late.start).toBe(early.start);
  });

  it("can heat two assigned ovens to different temperatures at the same time", () => {
    const { plan, run } = twoBakes("450 [degF]", "10 min", equipment(2));
    const now = task(plan, "prep").end;
    const { tl, early, late } = run({ now, done: [], running: [] });
    expect(task(tl, "preheat@oven 1").start).toBe(now);
    expect(task(tl, "preheat@oven 2").start).toBe(now);
    expect(early.start).toBe(now + 15 * minute);
    expect(late.start).toBe(early.start);
  });

  it("shares a rack only once the cook starts the bake that sets the next temperature", () => {
    const { lib, exp } = recipe(
      Implementation.parse({
        id: "change-while-baking",
        produces: ["a", "b", "c", "d"].map((port) => ({ port, product: "water" })),
        params: {},
        equipment: { oven: { type: "oven" } },
        nodes: [
          op("prep", "mix", "passive", "40 min"),
          { ...op("a", "bake", "passive", "10 min"), in: ["prep"], uses: ["oven"], effects: { oven: "450 [degF]" } },
          { ...op("d", "mix", "active", "15 min"), in: ["prep"] },
          { ...op("b", "bake", "active", "30 min"), uses: ["oven"], effects: { oven: "350 [degF]" } },
          { ...op("c", "bake", "passive", "20 min"), uses: ["oven"], settings: { oven: "350 [degF]" } },
        ],
        outputs: { a: { from: "a" }, b: { from: "b" }, c: { from: "c" }, d: { from: "d" } },
      }),
    );
    const now = -30 * minute;
    const opts = { equipment: equipment(), serveBy: { a: now, d: now } };
    const plan = schedule(exp, lib, opts);
    expect(plan.issues).toEqual([]);
    expect(plan.tasks.some((t) => t.inferred)).toBe(false);
    const tl = replan(exp, lib, plan, { now, done: [], running: [] }, opts);
    const b = task(tl, "b");
    const c = task(tl, "c");
    expect(validateTimeline(exp, lib, tl, opts).filter((issue) => !issue.endsWith(": ends after serving"))).toEqual([]);
    expect(task(tl, "a").end).toBe(20 * minute);
    expect(b.start).toBe(task(tl, "d").end);
    expect(c.start).toBeGreaterThanOrEqual(b.start);
    expect(c.start).toBeLessThan(b.end);
  });

  it("shares the oven with a topping added partway through the bake that sets its temperature", () => {
    const { lib, exp } = recipe(
      Implementation.parse({
        id: "bake-with-topping",
        produces: [{ port: "out", product: "water" }],
        params: {},
        equipment: { oven: { type: "oven" } },
        nodes: [
          op("prep", "mix", "active", "15 min"),
          { ...op("topping", "bake", "passive", "10 min"), uses: ["oven"], settings: { oven: "350 [degF]" } },
          {
            ...op("base", "bake", "passive", "30 min"),
            in: ["prep", { from: "topping", interject: { at: "20 min" } }],
            uses: ["oven"],
            effects: { oven: "350 [degF]" },
          },
        ],
        outputs: { out: { from: "base" } },
      }),
    );
    const opts = { equipment: equipment() };
    const plan = schedule(exp, lib, opts);
    expect(plan.issues).toEqual([]);
    const run = (now: number) => replan(exp, lib, plan, { now, done: [], running: [] }, opts);
    expect(run(task(plan, "prep").start).tasks).toEqual(plan.tasks);
    const tl = run(task(plan, "base").start);
    const base = task(tl, "base");
    const topping = task(tl, "topping");
    expect(base.start).toBe(task(tl, "prep").end);
    expect(topping.start).toBe(base.start);
    expect(topping.end).toBeLessThanOrEqual(base.start + 20 * minute);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual(["base: ends after serving"]);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EquipmentSnapshot, EquipmentTypes, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Progress, type Timeline, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const apartment = EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json")));
const minute = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;

const op = (id: string, technique: string, duration: string) => ({
  id,
  kind: "op",
  technique,
  text: id,
  time: { attention: technique === "bake" ? "passive" : "active", duration },
});
const bake = (id: string, temp: string, duration: string) => ({
  ...op(id, "bake", duration),
  in: ["prep"],
  uses: ["oven", `sheet_${id}`],
  settings: { oven: temp },
});

/** Two bakes after one prep, with the preheats inferred by the scheduler (#26). */
function twoBakes(temp: string, prep: string, oven = { count: 1, holds: 2 }) {
  const items = apartment.items.map((item) => (item.type === "oven" ? { ...item, ...oven } : item));
  const opts = { equipment: { kitchen: resolveEquipment({ ...apartment, items }, registry), registry } };
  const impl = Implementation.parse({
    id: "two-bakes",
    produces: [{ port: "out", product: "water" }],
    params: {},
    equipment: {
      oven: { type: "oven" },
      sheet_a: { type: "rimmed-baking-sheet" },
      sheet_b: { type: "rimmed-baking-sheet" },
    },
    nodes: [
      op("prep", "mix", prep),
      bake("a", "350 [degF]", "30 min"),
      bake("b", temp, "20 min"),
      { ...op("serve", "serve", "1 min"), in: ["a", "b"] },
    ],
    outputs: { out: { from: "serve" } },
  });
  const lib = buildLibrary([
    { format: "recipe-graph/1.0", products: [{ id: "water", name: "Water" }], implementations: [impl] },
  ]);
  const exp = expand(lib, impl.id);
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
  const { plan, first, run } = twoBakes(temp, "10 min", { count: 1, holds });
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
    const { plan, run } = twoBakes("450 [degF]", "10 min", { count: 2, holds: 2 });
    const now = task(plan, "prep").end;
    const { tl, early, late } = run({ now, done: [], running: [] });
    expect(task(tl, "preheat@oven 1").start).toBe(now);
    expect(task(tl, "preheat@oven 2").start).toBe(now);
    expect(early.start).toBe(now + 15 * minute);
    expect(late.start).toBe(early.start);
  });
});

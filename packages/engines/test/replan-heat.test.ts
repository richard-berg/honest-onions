import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EquipmentSnapshot, EquipmentTypes, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Timeline, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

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

/** The two bakes from schedule #26, with prep and the first preheat done and the first bake starting late. */
function lateBake(temp: string, snapshot = apartment) {
  const opts = { equipment: { kitchen: resolveEquipment(snapshot, registry), registry } };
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
      op("prep", "mix", "10 min"),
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
  const now = first.start + 10 * minute;
  const done = [task(plan, "prep"), task(plan, "preheat@oven")];
  const tl = replan(exp, lib, plan, { now, done, running: [{ node: first.node, start: now }] }, opts);
  const running = task(tl, first.node);
  expect(running).toMatchObject({ start: now, end: first.end + 10 * minute });
  return { tl, running, next: task(tl, second.node), issues: validateTimeline(exp, lib, tl, opts) };
}

describe("replan with a late bake in one oven", () => {
  it("waits for the running bake before changing temperature, then finishes preheating before baking", () => {
    const { tl, running, next, issues } = lateBake("450 [degF]");
    expect(issues).toEqual(["serve: ends after serving"]);
    const change = task(tl, "preheat@oven#2");
    expect(change.start).toBe(running.end);
    expect(change.end).toBe(change.start + 15 * minute);
    expect(next.start).toBe(change.end);
    expect(tl.issues).toEqual(["serve: ends 10 min after serving"]);
  });

  it("waits for the only rack even when the temperature stays the same", () => {
    const items = apartment.items.map((item) => (item.type === "oven" ? { ...item, holds: 1 } : item));
    const { running, next, issues } = lateBake("350 [degF]", { ...apartment, items });
    expect(next.start).toBe(running.end);
    expect(issues).toEqual(["serve: ends after serving"]);
  });

  it("shares both racks at one temperature after a single preheat", () => {
    const { tl, running, next, issues } = lateBake("350 [degF]");
    expect(tl.tasks.filter((t) => t.inferred)).toHaveLength(1);
    expect(next.start).toBe(running.start);
    expect(issues).toEqual(["serve: ends after serving"]);
  });
});

import { equipmentId, productId, techniqueId } from "./references.ts";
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
  const items = apartment.items.map((item) => (item.type === equipmentId("oven") ? { ...item, count, holds } : item));
  return { kitchen: resolveEquipment({ ...apartment, items }, registry), registry };
}

function recipe(impl: Implementation) {
  const lib = buildLibrary([
    {
      format: "recipe-graph/2.0",
      products: [{ id: productId("water"), slug: "water", name: "Water" }],
      implementations: [impl],
    },
  ]);
  return { lib, exp: expand(lib, impl.id) };
}

const op = (id: string, technique: string, attention: string, duration: string) => ({
  id,
  kind: "op",
  technique: techniqueId(technique),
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
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {
        oven: { type: equipmentId("oven") },
        sheet_a: { type: equipmentId("rimmed-baking-sheet") },
        sheet_b: { type: equipmentId("rimmed-baking-sheet") },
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
  const done = [task(plan, "prep"), task(plan, `preheat@${equipmentId("oven")}`)];
  const result = run({ now, done, running: [{ node: first.node, start: now }] });
  expect(result.early).toMatchObject({ start: now, end: first.end + 10 * minute });
  return result;
}

describe("replan with oven temperatures and racks", () => {
  it("waits for the running bake before changing temperature and finishes preheating before baking", () => {
    const { tl, early, late } = lateBake("450 [degF]");
    const change = task(tl, `preheat@${equipmentId("oven")}#2`);
    expect(change.start).toBe(early.end);
    expect(change.end).toBe(change.start + 15 * minute);
    expect(late.start).toBe(change.end);
    expect(tl.issues).toEqual(["serve: ends 10 min after serving"]);
  });

  it("keeps the first temperature until its bake finishes even when prep outlasts the first preheat", () => {
    const { plan, run } = twoBakes("450 [degF]", "30 min");
    const now = task(plan, `preheat@${equipmentId("oven")}#2`).start;
    const { tl, early, late } = run({ now, done: [], running: [] });
    expect(task(tl, "prep")).toMatchObject({ start: now, end: now + 30 * minute });
    expect(task(tl, `preheat@${equipmentId("oven")}`)).toMatchObject({ start: now, end: now + 15 * minute });
    expect(early.start).toBe(now + 30 * minute);
    const change = task(tl, `preheat@${equipmentId("oven")}#2`);
    expect(change).toMatchObject({ start: early.end, end: early.end + 15 * minute });
    expect(late.start).toBe(change.end);
  });

  it("waits for the only rack even when the temperature stays the same", () => {
    const { early, late } = lateBake("350 [degF]", 1);
    expect(late.start).toBe(early.end);
  });

  it("shares both racks at one temperature after a single preheat", () => {
    const { tl, early, late } = lateBake("350 [degF]");
    expect(tl.tasks.filter((t) => t.kind !== "step")).toHaveLength(1);
    expect(late.start).toBe(early.start);
  });

  it("can heat two assigned ovens to different temperatures at the same time", () => {
    const { plan, run } = twoBakes("450 [degF]", "10 min", equipment(2));
    const now = task(plan, "prep").end;
    const { tl, early, late } = run({ now, done: [], running: [] });
    expect(task(tl, `preheat@${equipmentId("oven")} 1`).start).toBe(now);
    expect(task(tl, `preheat@${equipmentId("oven")} 2`).start).toBe(now);
    expect(early.start).toBe(now + 15 * minute);
    expect(late.start).toBe(early.start);
  });

  it("shares a rack only once the cook starts the bake that sets the next temperature", () => {
    const { lib, exp } = recipe(
      Implementation.parse({
        id: "change-while-baking",
        produces: ["a", "b", "c", "d"].map((port) => ({ port, product: productId("water") })),
        params: {},
        equipment: { oven: { type: equipmentId("oven") } },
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
    expect(plan.tasks.some((t) => t.kind !== "step")).toBe(false);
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
        produces: [{ port: "out", product: productId("water") }],
        params: {},
        equipment: { oven: { type: equipmentId("oven") } },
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

it.each([false, true])("revisits topping after delayed mixing, extra=%s", (extra) => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "delayed-topping",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        op("prep", "mix", "passive", "30 min"),
        {
          ...op("topping", "bake", "passive", "10 min"),
          uses: ["oven"],
          settings: { oven: "350 [degF]" },
        },
        { ...op("mix", "mix", "active", "5 min"), in: ["prep", "topping"] },
        ...(extra ? [{ ...op("finish", "mix", "passive", "3 min"), in: ["mix"] }] : []),
        {
          ...op("base", "bake", "passive", "30 min"),
          in: [{ from: extra ? "finish" : "mix", interject: { at: "20 min" } }],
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
  const now = task(plan, "base").start;
  const tl = replan(exp, lib, plan, { now, done: [], running: [] }, opts);
  const base = task(tl, "base");
  const topping = task(tl, "topping");
  const input = task(tl, extra ? "finish" : "mix");

  expect(base.start).toBe(now + (extra ? 18 : 15) * minute);
  expect(topping.start).toBeGreaterThanOrEqual(base.start);
  expect(topping.end).toBeLessThanOrEqual(task(tl, "mix").start);
  expect(input.end).toBeLessThanOrEqual(base.start + 20 * minute);
  expect(validateTimeline(exp, lib, tl, opts)).toEqual(["base: ends after serving"]);
});

it.each(["running", "done"])("finishes the 450 run first when %s", (status) => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "reordered-heat",
      produces: ["a", "b"].map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        {
          ...op("a", "bake", "passive", "30 min"),
          uses: ["oven"],
          settings: { oven: "350 [degF]" },
        },
        {
          ...op("b", "bake", "passive", "20 min"),
          uses: ["oven"],
          settings: { oven: "450 [degF]" },
        },
      ],
      outputs: { a: { from: "a" }, b: { from: "b" } },
    }),
  );
  const opts = { equipment: equipment(), serveBy: { a: -35 * minute } };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);

  const hot = task(plan, `preheat@${equipmentId("oven")}#2`);
  expect(hot.settings?.[equipmentId("oven")]).toBe("450 [degF]");
  const now = hot.end;
  const start = now - (status === "done" ? 16 : 5) * minute;
  const end = start + hot.end - hot.start;
  const progress: Progress = {
    now,
    done: status === "done" ? [{ node: hot.node, start, end }] : [],
    running: status === "running" ? [{ node: hot.node, start }] : [],
  };

  const tl = replan(exp, lib, plan, progress, opts);
  const cold = task(tl, `preheat@${equipmentId("oven")}`);
  const a = task(tl, "a");
  const b = task(tl, "b");

  expect(task(tl, hot.node)).toMatchObject({ start, end });
  expect(b.start).toBe(Math.max(now, end));
  expect(cold.start).toBe(b.end);
  expect(a.start).toBe(cold.end);
  expect(validateTimeline(exp, lib, tl, opts).filter((issue) => !issue.endsWith(": ends after serving"))).toEqual([]);
});

it("keeps a rack for the base while placing two separate interjections", () => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "paired-toppings",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        ...["first", "second"].map((id) => ({
          ...op(id, "bake", "passive", "10 min"),
          uses: ["oven"],
          settings: { oven: "350 [degF]" },
        })),
        {
          ...op("base", "bake", "passive", "30 min"),
          uses: ["oven"],
          effects: { oven: "350 [degF]" },
          in: [
            { from: "first", interject: { at: "10 min" } },
            { from: "second", interject: { at: "20 min" } },
          ],
        },
      ],
      outputs: { out: { from: "base" } },
    }),
  );
  const opts = { equipment: equipment() };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const now = task(plan, "base").start + 10 * minute;
  const tl = replan(exp, lib, plan, { now, done: [], running: [] }, opts);
  expect(task(tl, "base").start).toBe(now);
  expect(task(tl, "first").start).toBe(now);
  expect(task(tl, "second").start).toBe(now + 10 * minute);
  expect(validateTimeline(exp, lib, tl, opts)).toEqual(["base: ends after serving"]);
});

it("uses an already completed heat setter when the first one is still waiting", () => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "shared-setters",
      produces: ["a", "b", "c"].map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        op("prep", "mix", "passive", "40 min"),
        { ...op("a", "bake", "passive", "20 min"), uses: ["oven"], effects: { oven: "350 [degF]" }, in: ["prep"] },
        { ...op("b", "bake", "passive", "10 min"), uses: ["oven"], effects: { oven: "350 [degF]" } },
        { ...op("c", "bake", "passive", "10 min"), uses: ["oven"], settings: { oven: "350 [degF]" } },
      ],
      outputs: { a: { from: "a" }, b: { from: "b" }, c: { from: "c" } },
    }),
  );
  const opts = { equipment: equipment(), serveBy: { a: -20 * minute } };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const now = task(plan, "c").start;
  const tl = replan(
    exp,
    lib,
    plan,
    { now, done: [{ node: "b", start: now - 10 * minute, end: now }], running: [] },
    opts,
  );
  expect(task(tl, "c").start).toBe(now);
  expect(task(tl, "a").start).toBeGreaterThan(now);
  const pending = replan(exp, lib, plan, { now, done: [], running: [] }, opts);
  expect(task(pending, "b").start).toBe(now);
  expect(task(pending, "c").start).toBe(now);
  for (const current of [tl, pending])
    expect(validateTimeline(exp, lib, current, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
});

it("uses a remaining preheat to restore a temperature after a required hotter bake", () => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "reheat",
      produces: ["a", "c"].map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        { ...op("a", "bake", "passive", "20 min"), uses: ["oven"], settings: { oven: "350 [degF]" } },
        { ...op("b", "bake", "passive", "15 min"), uses: ["oven"], settings: { oven: "450 [degF]" } },
        { ...op("c", "bake", "passive", "20 min"), uses: ["oven"], settings: { oven: "350 [degF]" }, in: ["b"] },
      ],
      outputs: { a: { from: "a" }, c: { from: "c" } },
    }),
  );
  const opts = { equipment: equipment(), serveBy: { a: -90 * minute } };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const last = task(plan, `preheat@${equipmentId("oven")}#3`);
  const now = last.end;
  const tl = replan(
    exp,
    lib,
    plan,
    { now, done: [{ node: last.node, start: last.start, end: last.end }], running: [] },
    opts,
  );
  expect(task(tl, `preheat@${equipmentId("oven")}`).start).toBeGreaterThanOrEqual(task(tl, "b").end);
  expect(task(tl, "c").start).toBeGreaterThanOrEqual(task(tl, `preheat@${equipmentId("oven")}`).end);
  expect(validateTimeline(exp, lib, tl, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
});

it.each([false, true])("does not rely on stale heat, downstream setter=%s", (downstream) => {
  const ports = ["a", "b", "c", "s", "h", ...(downstream ? ["d"] : [])];
  const setter = (id: string, temp: string) => ({
    ...op(id, "bake", "passive", "10 min"),
    uses: ["oven"],
    effects: { oven: temp },
  });
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "stale-heat",
      produces: ports.map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        setter("s", "350 [degF]"),
        op("prep", "mix", "passive", "20 min"),
        { ...op("a", "bake", "passive", "10 min"), in: ["prep"], uses: ["oven"], settings: { oven: "350 [degF]" } },
        ...(downstream ? [{ ...setter("d", "350 [degF]"), in: ["a"] }] : []),
        setter("h", "450 [degF]"),
        { ...setter("b", "450 [degF]"), in: [downstream ? "d" : "a"] },
        setter("c", "350 [degF]"),
      ],
      outputs: Object.fromEntries(ports.map((port) => [port, { from: port }])),
    }),
  );
  const opts = {
    equipment: equipment(),
    serveBy: {
      s: -110 * minute,
      a: -90 * minute,
      ...(downstream ? { d: -80 * minute } : {}),
      h: -70 * minute,
      b: -60 * minute,
      c: -50 * minute,
    },
  };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const done = ["s", "h"].map((node) => ({ node, start: task(plan, node).start, end: task(plan, node).end }));
  const finished = [...done, { node: "prep", start: task(plan, "prep").start, end: task(plan, "prep").end }];
  const ready = replan(exp, lib, plan, { now: -70 * minute, done: finished, running: [] }, opts);
  expect(task(ready, "c").start).toBeLessThanOrEqual(task(ready, "a").start);
  expect(validateTimeline(exp, lib, ready, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
  const tl = replan(exp, lib, plan, { now: -60 * minute, done, running: [] }, opts);
  for (const held of done) expect(task(tl, held.node)).toMatchObject(held);
  expect(task(tl, "c").start).toBeLessThanOrEqual(task(tl, "a").start);
  expect(validateTimeline(exp, lib, tl, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
});

it("preserves an interjection when a later independent bake can also set the heat", () => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "two-rack-setters",
      produces: ["base", "other"].map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        { ...op("topping", "bake", "passive", "10 min"), uses: ["oven"], settings: { oven: "350 [degF]" } },
        {
          ...op("base", "bake", "passive", "30 min"),
          in: [{ from: "topping", interject: { at: "10 min" } }],
          uses: ["oven"],
          effects: { oven: "350 [degF]" },
        },
        { ...op("other", "bake", "passive", "10 min"), uses: ["oven"], effects: { oven: "350 [degF]" } },
      ],
      outputs: { base: { from: "base" }, other: { from: "other" } },
    }),
  );
  const opts = { equipment: equipment() };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  expect(task(plan, "other").start).toBeGreaterThan(task(plan, "base").start);
  const tl = replan(exp, lib, plan, { now: task(plan, "base").start, done: [], running: [] }, opts);
  expect(tl.tasks).toEqual(plan.tasks);
  expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
  const now = task(plan, "base").start + minute;
  const late = replan(exp, lib, plan, { now, done: [], running: [] }, opts);
  expect(task(late, "base").start).toBe(now);
  expect(task(late, "topping").start).toBe(now);
  expect(validateTimeline(exp, lib, late, opts)).toEqual(["base: ends after serving"]);
});

it("does not wait for a future setter just because an earlier one finished", () => {
  const ports = ["a", "b", "c"];
  const bakeAt = (name: string, temp: string) => ({
    ...op(name, "bake", "passive", "10 min"),
    uses: ["oven"],
    effects: { oven: temp },
  });
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "independent-setters",
      produces: ports.map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        op("prep", "mix", "passive", "70 min"),
        bakeAt("a", "350 [degF]"),
        bakeAt("b", "450 [degF]"),
        { ...bakeAt("c", "450 [degF]"), in: ["prep"] },
      ],
      outputs: Object.fromEntries(ports.map((port) => [port, { from: port }])),
    }),
  );
  const opts = { equipment: equipment(1, 1), serveBy: { a: -40 * minute, b: -30 * minute } };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const now = -50 * minute;
  const tl = replan(
    exp,
    lib,
    plan,
    { now, done: [{ node: "b", start: now - 10 * minute, end: now }], running: [] },
    opts,
  );
  expect(task(tl, "a").start).toBe(now);
  expect(task(tl, "c").start).toBe(20 * minute);
  expect(validateTimeline(exp, lib, tl, opts)).toEqual(["c: ends after serving"]);
});

it("orders pending runs across an intervening completed temperature", () => {
  const ports = ["a", "b", "c", "d", "e"];
  const bakeAt = (id: string, temp: string) => ({
    ...op(id, "bake", "passive", "10 min"),
    uses: ["oven"],
    effects: { oven: temp },
  });
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "pending-temp",
      produces: ports.map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        op("prep", "mix", "passive", "30 min"),
        { ...bakeAt("a", "350 [degF]"), in: ["prep"] },
        bakeAt("b", "450 [degF]"),
        { ...op("mix", "mix", "passive", "20 min"), in: ["b"] },
        { ...bakeAt("c", "350 [degF]"), in: ["mix"] },
        bakeAt("d", "450 [degF]"),
        bakeAt("e", "400 [degF]"),
      ],
      outputs: Object.fromEntries(ports.map((port) => [port, { from: port }])),
    }),
  );
  const opts = {
    equipment: equipment(1, 1),
    serveBy: { a: -60 * minute, b: -50 * minute, c: -20 * minute, d: -10 * minute },
  };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const now = -70 * minute;
  const tl = replan(
    exp,
    lib,
    plan,
    { now, done: [{ node: "d", start: now - 10 * minute, end: now }], running: [] },
    opts,
  );
  expect(task(tl, "b").start).toBe(task(tl, "a").end);
  expect(task(tl, "e").start).toBe(task(tl, "c").end);
  expect(validateTimeline(exp, lib, tl, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
});

it("keeps an interjection deadline for an already running dish", () => {
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "running-interjection",
      produces: ["a", "r"].map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        op("prep", "mix", "passive", "30 min"),
        { ...op("a", "bake", "passive", "10 min"), uses: ["oven"], effects: { oven: "350 [degF]" }, in: ["prep"] },
        { ...op("b", "bake", "passive", "10 min"), uses: ["oven"], effects: { oven: "450 [degF]" } },
        { ...op("r", "mix", "passive", "30 min"), in: [{ from: "b", interject: { at: "20 min" } }] },
      ],
      outputs: { a: { from: "a" }, r: { from: "r" } },
    }),
  );
  const opts = { equipment: equipment(1, 1), serveBy: { a: -20 * minute } };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const start = task(plan, "r").start;
  const tl = replan(exp, lib, plan, { now: start + minute, done: [], running: [{ node: "r", start }] }, opts);
  expect(task(tl, "b").end).toBeLessThanOrEqual(start + 20 * minute);
  expect(validateTimeline(exp, lib, tl, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
});

it("keeps the pending preheat and consumer together when a fixed run needs that consumer", () => {
  const ports = ["s", "a", "h", "k", "t"];
  const set = (id: string, temp: string) => ({
    ...op(id, "bake", "passive", "10 min"),
    uses: ["oven"],
    effects: { oven: temp },
  });
  const { lib, exp } = recipe(
    Implementation.parse({
      id: "pending-consumer",
      produces: ports.map((port) => ({ port, product: productId("water") })),
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        op("prep", "mix", "passive", "40 min"),
        set("s", "350 [degF]"),
        { ...op("a", "bake", "passive", "10 min"), in: ["prep"], uses: ["oven"], settings: { oven: "350 [degF]" } },
        set("h", "450 [degF]"),
        { ...set("k", "450 [degF]"), in: ["a"] },
        set("t", "400 [degF]"),
      ],
      outputs: Object.fromEntries(ports.map((port) => [port, { from: port }])),
    }),
  );
  const opts = {
    equipment: equipment(1, 1),
    serveBy: { s: -40 * minute, a: -30 * minute, h: -20 * minute, k: -10 * minute },
  };
  const plan = schedule(exp, lib, opts);
  expect(plan.issues).toEqual([]);
  const now = -20 * minute;
  const tl = replan(
    exp,
    lib,
    plan,
    { now, done: [{ node: "h", start: now - 10 * minute, end: now }], running: [] },
    opts,
  );
  expect(task(tl, "t").start).toBeGreaterThanOrEqual(task(tl, "a").end);
  expect(validateTimeline(exp, lib, tl, opts).filter((x) => !x.endsWith(": ends after serving"))).toEqual([]);
});

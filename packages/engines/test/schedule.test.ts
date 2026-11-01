import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Goals, type Timeline, clock, compareGoals, renderTimeline, schedule, validateTimeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures).filter((f) => f.endsWith(".json")).map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))), registry);
const equipment = { kitchen, registry };

const H = 3600;
const M = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;
const hard = (issues: readonly string[]) => issues.filter((i) => /starts before|over-books|ends after/.test(i));

describe("schedule v0 (#25): golden cases from whipped-cream.json", () => {
  const exp = expand(lib, "chocolate-pots-de-creme");
  const tl = schedule(exp, lib, { equipment });

  it("pots de crème: the chill starts by about T - 4h35m, and whipping finishes within 15 min of T, overlapping the temper", () => {
    const chill = task(tl, "chill");
    expect(chill.start).toBeGreaterThanOrEqual(-(4 * H + 45 * M));
    expect(chill.start).toBeLessThanOrEqual(-(4 * H + 25 * M));
    expect(chill.range).toEqual({ min: 4 * H });
    const whip = task(tl, "cream/high");
    expect(whip.end).toBeGreaterThanOrEqual(-15 * M);
    expect(task(tl, "cream/low").start).toBeLessThan(task(tl, "temper").end);
    expect(task(tl, "serve").end).toBe(0);
  });

  it("rhubarb fool: assembled at T - 6h is valid within the assembled fool's 6 h fridge hold; earlier isn't", () => {
    const fool = expand(lib, "rhubarb-fool");
    const jit = schedule(fool, lib, { equipment });
    expect(task(jit, "assemble").end).toBe(0);
    const shift = (by: number): Timeline => ({ ...jit, tasks: jit.tasks.map((t) => ({ ...t, start: t.start - by, end: t.end - by })) });
    expect(validateTimeline(fool, lib, shift(6 * H), { equipment })).toEqual([]);
    expect(validateTimeline(fool, lib, shift(6 * H + M), { equipment })).toEqual(["assemble: ready 6 h 1 min before serving, but keeps 6 h"]);
  });
});

describe("schedule v0 (#25): constraints", () => {
  it("schedules every fixture in both modes without breaking order, the cook, or the equipment, deterministically", () => {
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const exp = expand(lib, impl.id);
      for (const mode of ["jit", "relaxed"] as const) {
        const tl = schedule(exp, lib, { equipment, mode });
        expect(hard(tl.issues), `${impl.id} ${mode}`).toEqual([]);
        expect(tl.tasks.every((t) => t.end <= 0 && Number.isInteger(t.start) && Number.isInteger(t.end))).toBe(true);
        const cook = tl.tasks.filter((t) => t.load === 100 && t.end > t.start);
        for (const a of cook) for (const b of cook) if (a !== b) expect(a.end <= b.start || b.end <= a.start, `${impl.id}: ${a.node} / ${b.node}`).toBe(true);
        expect(schedule(exp, lib, { equipment, mode })).toEqual(tl);
      }
    }
  });

  it("keeps a no-wait chain back to back (carbonara: drain, reserve the water, temper the sauce, toss)", () => {
    const tl = schedule(expand(lib, "spaghetti-carbonara-bacon"), lib, { equipment });
    expect(task(tl, "reserve_water").start).toBe(task(tl, "drain").end);
    expect(task(tl, "temper_sauce").start).toBe(task(tl, "reserve_water").end);
    expect(task(tl, "combine").start).toBe(task(tl, "temper_sauce").end);
    // The steps between drain and toss are forced waits for the pasta, not violations.
    expect(tl.issues.filter((i) => /waits/.test(i))).toEqual([]);
  });

  it("shares the oven's two racks and reports equipment the kitchen lacks or has too few of", () => {
    const op = (id: string, extra: object) => ({ id, kind: "op", technique: "bake", text: id, ...extra });
    const bake = (id: string) => op(id, { uses: ["oven", "sheet"], time: { attention: "passive", duration: "30 min" } });
    const impl = Implementation.parse({
      id: "three-trays",
      produces: [{ port: "out", product: "water" }],
      params: {},
      equipment: { oven: { type: "oven" }, sheet: { type: "rimmed-baking-sheet" }, grill: { type: "charcoal-grill" }, plates: { type: "plate", count: "10" } },
      nodes: [bake("a"), bake("b"), bake("c"), op("serve", { in: ["a", "b", "c"], uses: ["grill", "plates"], time: { attention: "active", duration: "1 min" } })],
      outputs: { out: { from: "serve" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [impl] }]);
    const tl = schedule(expand(l, "three-trays"), l, { equipment });
    const bakes = ["a", "b", "c"].map((id) => task(tl, id));
    const overlapping = bakes.filter((x) => bakes.some((y) => y !== x && x.start < y.end && y.start < x.end));
    expect(overlapping).toHaveLength(2);
    expect(Math.min(...bakes.map((b) => b.start))).toBe(-(M + 60 * M));
    expect(tl.issues).toEqual(["grill: the kitchen has no charcoal-grill", "plates: needs 10 plate, the kitchen has 8"]);
  });

  it("reports when the recipe doesn't fit the cook's window", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    expect(schedule(exp, lib, { equipment, available: [-5 * H, 0] }).issues).toContain("doesn't fit the window: the first hands-on step starts 5 h 57 min before serving; the window opens 5 h before");
    expect(schedule(exp, lib, { equipment, available: [-7 * H, 0] }).issues.some((i) => i.startsWith("doesn't fit"))).toBe(false);
  });
});

describe("schedule v0 (#25): durations", () => {
  it("uses the middle of a range, the minimum of an open one, the cook's state, and amounts per unit", () => {
    const pots = schedule(expand(lib, "chocolate-pots-de-creme"), lib, { equipment });
    expect(task(pots, "custard").end - task(pots, "custard").start).toBe(10 * M);
    expect(task(pots, "custard").range).toEqual({ min: 8 * M, max: 12 * M });
    expect(task(pots, "chill").end - task(pots, "chill").start).toBe(4 * H);
    // Irish coffee whips 1 fl oz by hand: "pourable" is 1-2 min per cup, so 90 s × 1/8.
    const coffee = schedule(expand(lib, "irish-coffee"), lib, { equipment });
    expect(task(coffee, "cream/whisk").end - task(coffee, "cream/whisk").start).toBe(11);
  });
});

describe("schedule v0 (#25): modes and goals", () => {
  it("relaxed keeps every 20 minutes under 70% of the cook where it can", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    const jit = schedule(exp, lib, { equipment });
    const relaxed = schedule(exp, lib, { equipment, mode: "relaxed" });
    expect(jit.goals.O).toBeGreaterThan(0);
    expect(relaxed.goals.O).toBe(0);
    expect(relaxed.goals.S).toBeGreaterThanOrEqual(jit.goals.S);
  });

  it("compares goals in the mode's order, within the tolerance (10 min or 5%; 5% for freshness)", () => {
    const g = (F: number, S: number, O: number): Goals => ({ F, S, O });
    expect(compareGoals("jit", g(1, 9000, 0), g(1.04, 3600, 0))).toBeGreaterThan(0);
    expect(compareGoals("jit", g(1, 3600, 0), g(2, 600, 0))).toBeLessThan(0);
    expect(compareGoals("jit", g(0, 3600, 0), g(0, 4100, 0))).toBe(0);
    expect(compareGoals("relaxed", g(5, 3600, 0), g(0, 3600, 900))).toBeLessThan(0);
    expect(compareGoals("relaxed", g(5, 3600, 0), g(0, 3600, 500))).toBeGreaterThan(0);
  });
});

describe("schedule v0 (#25): text", () => {
  it("prints clock times, lanes, goals, and issues", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    const text = renderTimeline(schedule(exp, lib, { equipment }), exp, 19 * 60);
    expect(text).toContain("schedule (just in time): serve by 19:00; start by 13:03, 5 h 57 min before");
    expect(text).toContain("  14:33–18:33           4 h           chill (chill)  [ramekin, refrigerator]");
    expect(text).toContain("  refrigerator: 14:33–18:33 chill");
    expect(text).toContain("! ramekins: needs 8 ramekin, the kitchen has 6");
    expect(clock(-20 * H, 8 * 60)).toBe("12:00 (1 day before)");
  });
});

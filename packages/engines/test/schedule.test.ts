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
import { loadLexicon } from "@honestonions/techniques";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import {
  type Goals,
  type Timeline,
  clock,
  compareGoals,
  renderTimeline,
  schedule,
  setting,
  validateTimeline,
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

const H = 3600;
const M = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;
const hard = (issues: readonly string[]) =>
  issues.filter((i) => /starts before|over-books|ends after|needs the .* while|isn't heated/.test(i));
const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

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
    const shift = (by: number): Timeline => ({
      ...jit,
      tasks: jit.tasks.map((t) => ({ ...t, start: t.start - by, end: t.end - by })),
    });
    expect(validateTimeline(fool, lib, shift(6 * H), { equipment })).toEqual([]);
    expect(validateTimeline(fool, lib, shift(6 * H + M), { equipment })).toEqual([
      "assemble: ready 6 h 1 min before serving, but keeps 6 h",
    ]);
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
        for (const a of cook)
          for (const b of cook)
            if (a !== b) expect(a.end <= b.start || b.end <= a.start, `${impl.id}: ${a.node} / ${b.node}`).toBe(true);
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
    const bake = (id: string) =>
      op(id, { uses: ["oven", "sheet"], time: { attention: "passive", duration: "30 min" } });
    const impl = Implementation.parse({
      id: "three-trays",
      produces: [{ port: "out", product: "water" }],
      params: {},
      equipment: {
        oven: { type: "oven" },
        sheet: { type: "rimmed-baking-sheet" },
        grill: { type: "charcoal-grill" },
        plates: { type: "plate", count: "10" },
      },
      nodes: [
        bake("a"),
        bake("b"),
        bake("c"),
        op("serve", {
          in: ["a", "b", "c"],
          uses: ["grill", "plates"],
          time: { attention: "active", duration: "1 min" },
        }),
      ],
      outputs: { out: { from: "serve" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/1.0", implementations: [impl] }]);
    const tl = schedule(expand(l, "three-trays"), l, { equipment });
    const bakes = ["a", "b", "c"].map((id) => task(tl, id));
    const overlapping = bakes.filter((x) => bakes.some((y) => y !== x && x.start < y.end && y.start < x.end));
    expect(overlapping).toHaveLength(2);
    expect(Math.min(...bakes.map((b) => b.start))).toBe(-(M + 60 * M));
    expect(tl.issues).toEqual([
      "grill: the kitchen has no charcoal-grill",
      "plates: needs 10 plate, the kitchen has 8",
    ]);
  });

  it("reports when the recipe doesn't fit the cook's window", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    expect(schedule(exp, lib, { equipment, available: [[-5 * H, 0]] }).issues).toContain(
      "doesn't fit the window: the first hands-on step starts 5 h 57 min before serving; the window opens 5 h before",
    );
    expect(
      schedule(exp, lib, { equipment, available: [[-7 * H, 0]] }).issues.some((i) => i.startsWith("doesn't fit")),
    ).toBe(false);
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

describe("schedule (#26): oven temperature, preheats, and racks", () => {
  const op = (id: string, extra: object) => ({ id, kind: "op", technique: "bake", text: id, ...extra });
  const bake = (id: string, temp: string, minutes: number) =>
    op(id, {
      in: ["prep"],
      uses: ["oven", `sheet_${id}`],
      settings: { oven: temp },
      time: { attention: "passive", duration: `${minutes} min` },
    });
  /** Two bakes after one 10-minute prep, with no preheat step: the scheduler adds them. */
  const twoBakes = (a: string, b: string) => {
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
        op("prep", { technique: "mix", time: { attention: "active", duration: "10 min" } }),
        bake("a", a, 30),
        bake("b", b, 20),
        op("serve", { technique: "serve", in: ["a", "b"], time: { attention: "active", duration: "1 min" } }),
      ],
      outputs: { out: { from: "serve" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/1.0", implementations: [impl] }]);
    return { l, exp: expand(l, "two-bakes") };
  };
  const twoOvens = resolveEquipment(
    EquipmentSnapshot.parse({
      format: "recipe-graph/1.0",
      id: "two-ovens",
      name: "Two ovens",
      items: [
        { type: "oven", count: 2 },
        { type: "rimmed-baking-sheet", count: 2 },
      ],
    }),
    registry,
  );

  it("inserts a preheat with the oven's default time, marked inferred, overlapping the cook's prep", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const tl = schedule(exp, l, { equipment });
    const pre = tl.tasks.filter((t) => t.inferred);
    expect(pre.map((t) => t.node)).toEqual(["preheat@oven"]);
    expect(pre[0]).toMatchObject({
      load: 0,
      resources: ["oven"],
      settings: { oven: "350 [degF]" },
      range: { min: 15 * M, max: 15 * M },
    });
    expect(pre[0]!.end - pre[0]!.start).toBe(15 * M);
    expect(pre[0]!.end).toBe(Math.min(task(tl, "a").start, task(tl, "b").start));
    expect(overlap(pre[0]!, task(tl, "prep"))).toBe(true);
    expect(tl.issues).toEqual([]);
  });

  it("racks: two sheets at one temperature share the oven", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const tl = schedule(exp, l, { equipment });
    expect(overlap(task(tl, "a"), task(tl, "b"))).toBe(true);
    expect(task(tl, "a").settings).toEqual({ oven: "350 [degF]" });
  });

  it("two temperatures never share an oven, and the change between them takes a preheat", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const tl = schedule(exp, l, { equipment });
    const [a, b] = [task(tl, "a"), task(tl, "b")];
    expect(overlap(a, b)).toBe(false);
    const [early, late] = a.start < b.start ? [a, b] : [b, a];
    const pre = tl.tasks.filter((t) => t.inferred);
    expect(pre.map((t) => [t.node, t.settings])).toEqual([
      ["preheat@oven", { oven: early.settings!["oven"] }],
      ["preheat@oven#2", { oven: late.settings!["oven"] }],
    ]);
    expect(pre[1]!.start).toBeGreaterThanOrEqual(early.end);
    expect(pre[1]!.end).toBe(late.start);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, l, tl, { equipment })).toEqual([]);
  });

  it("validates hand-edited timelines: two temperatures at once, and a run with no preheat", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const tl = schedule(exp, l, { equipment });
    const [a, b] = [task(tl, "a"), task(tl, "b")];
    const [early, late] = a.start < b.start ? [a, b] : [b, a];
    // Slide the later bake back over the earlier one, its preheat with it.
    const by = late.start - early.start;
    const slid: Timeline = {
      ...tl,
      tasks: tl.tasks.map((t) =>
        t.node === late.node || t.node === "preheat@oven#2" ? { ...t, start: t.start - by, end: t.end - by } : t,
      ),
    };
    expect(validateTimeline(exp, l, slid, { equipment })).toContain(
      `${late.node}: needs the oven at ${setting(late.settings!["oven"]!)} while ${early.node} needs ${setting(early.settings!["oven"]!)}`,
    );
    const unheated: Timeline = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "preheat@oven#2") };
    expect(validateTimeline(exp, l, unheated, { equipment })).toEqual([
      `${late.node}: the oven isn't heated to ${setting(late.settings!["oven"]!)} first`,
    ]);
  });

  it("a kitchen with two ovens runs both temperatures at once, one per oven", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const opts = { equipment: { kitchen: twoOvens, registry } };
    const tl = schedule(exp, l, opts);
    expect(overlap(task(tl, "a"), task(tl, "b"))).toBe(true);
    expect(
      new Set([...task(tl, "a").resources, ...task(tl, "b").resources].filter((r) => r.startsWith("oven"))),
    ).toEqual(new Set(["oven 1", "oven 2"]));
    expect(
      tl.tasks
        .filter((t) => t.inferred)
        .map((t) => t.node)
        .sort(),
    ).toEqual(["preheat@oven 1", "preheat@oven 2"]);
    expect(validateTimeline(exp, l, tl, opts)).toEqual([]);
  });

  it("buttermilk soup: roasts at 375 °F, then the oven drops to 350 °F for the pepitas while the soup simmers and blends", () => {
    const tl = schedule(expand(lib, "soup-roasted-broccoli-buttermilk"), lib, { equipment });
    expect(task(tl, "roast").settings).toEqual({ oven: "375 [degF]" });
    expect(task(tl, "toast").settings).toEqual({ oven: "350 [degF]" });
    expect(task(tl, "lower_oven").start).toBeGreaterThanOrEqual(task(tl, "roast").end);
    expect(task(tl, "toast").start).toBeGreaterThanOrEqual(task(tl, "lower_oven").end);
    expect(overlap(task(tl, "toast"), task(tl, "simmer")) || overlap(task(tl, "toast"), task(tl, "puree"))).toBe(true);
    // The recipe's own preheat and lowering do the work: nothing inferred.
    expect(tl.tasks.some((t) => t.inferred && t.node.startsWith("preheat@"))).toBe(false);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("French onion soup: the croutons toast while the soup simmers, then the oven switches to broil", () => {
    const tl = schedule(expand(lib, "french-onion-soup"), lib, { equipment });
    expect(task(tl, "toast").settings).toEqual({ oven: "400 [degF]" });
    expect(overlap(task(tl, "toast"), task(tl, "simmer"))).toBe(true);
    expect(task(tl, "broiler").start).toBeGreaterThanOrEqual(task(tl, "toast").end);
    expect(task(tl, "broil")).toMatchObject({ settings: { oven: "broil" } });
    expect(task(tl, "broil").start).toBeGreaterThanOrEqual(task(tl, "broiler").end);
    expect(tl.tasks.some((t) => t.inferred && t.node.startsWith("preheat@"))).toBe(false);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("butternut risotto: two sheets (45 and 30 min) at 400 °F share one oven", () => {
    const tl = schedule(expand(lib, "risotto-butternut-pressure-cooker"), lib, { equipment });
    const [chunks, dice] = [task(tl, "roast_chunks"), task(tl, "roast_dice")];
    expect([chunks.end - chunks.start, dice.end - dice.start]).toEqual([45 * M, 30 * M]);
    expect(overlap(chunks, dice)).toBe(true);
    expect(chunks.start).toBeGreaterThanOrEqual(task(tl, "preheat").end);
    // The preheat runs while the cook cuts the squash.
    expect(overlap(task(tl, "preheat"), task(tl, "cut"))).toBe(true);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("a step on the oven with no setting takes the recipe's preheat temperature, after the preheat (cornbread's brown butter)", () => {
    const tl = schedule(expand(lib, "cornbread-brown-butter"), lib, { equipment });
    expect(task(tl, "brown").settings).toEqual({ oven: "425 [degF]" });
    expect(task(tl, "brown").start).toBeGreaterThanOrEqual(task(tl, "preheat").end);
    expect(tl.tasks.some((t) => t.inferred && t.node.startsWith("preheat@"))).toBe(false);
  });

  it("a recipe's preheat with no time takes the oven's (jollof)", () => {
    const tl = schedule(expand(lib, "jollof-chicken-thighs"), lib, { equipment });
    expect(task(tl, "preheat").end - task(tl, "preheat").start).toBe(15 * M);
    expect(tl.issues.join("\n")).not.toMatch(/no duration[^\n]*\bpreheat\b/);
  });

  it("a menu's courses take turns in one oven at their own temperatures", () => {
    const tl = schedule(expand(lib, "menu-fall-dinner"), lib, { equipment });
    const oven = tl.tasks.filter((t) => t.settings?.["oven"]);
    expect(new Set(oven.map((t) => t.settings!["oven"]))).toEqual(new Set(["350 [degF]", "375 [degF]", "400 [degF]"]));
    for (const x of oven) for (const y of oven) if (x !== y && overlap(x, y)) expect(x.settings).toEqual(y.settings);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("prints each oven step's setting and marks inferred preheats", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const text = renderTimeline(schedule(exp, l, { equipment }), exp, 19 * 60);
    expect(text).toMatch(/15 min {11}preheat@oven \(preheat; inferred\) {2}\[oven @ 350 °F\]/);
    expect(text).toMatch(
      /a \(bake\) {2}\[oven @ 350 °F, rimmed-baking-sheet\]|a \(bake\) {2}\[rimmed-baking-sheet, oven @ 350 °F\]/,
    );
  });
});

describe("schedule: sous vide baths in the ChefSteps fixtures (#10)", () => {
  const BATH = "sous-vide-circulator";
  const onBath = (tl: Timeline) => tl.tasks.filter((t) => t.resources.includes(BATH)).sort((a, b) => a.start - b.start);

  it("poutine: one circulator runs the fries at 90 °C, then reheats to 75 °C for the cheese sauce, each run after its own preheat", () => {
    const tl = schedule(expand(lib, "poutine-modern"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(onBath(tl).map((t) => [t.node, t.settings?.[BATH]])).toEqual([
      ["preheat@sous-vide-circulator", "90 Cel"],
      ["fries/cook", "90 Cel"],
      ["preheat@sous-vide-circulator#2", "75 Cel"],
      ["sauce/cook", "75 Cel"],
    ]);
    expect(task(tl, "preheat@sous-vide-circulator#2")).toMatchObject({
      inferred: true,
      range: { min: 20 * M, max: 20 * M },
    });
    expect(task(tl, "plate_up").end).toBe(0);
    expect(tl.issues.filter((i) => /the kitchen has no/.test(i))).toEqual([
      "fries/sealer: the kitchen has no vacuum-sealer",
      "sauce/sealer: the kitchen has no vacuum-sealer",
      "demi/stock/cooker: the kitchen has no pressure-cooker",
    ]);
  });

  it("bourguignon: the 24-hour bath starts the day before, after a preheat at 135 °F", () => {
    const tl = schedule(expand(lib, "boeuf-bourguignon-chefsteps"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    const cook = task(tl, "cook");
    expect(cook.end - cook.start).toBe(24 * H);
    expect(cook.start).toBeLessThan(-24 * H);
    expect(onBath(tl).map((t) => [t.node, t.settings?.[BATH]])).toEqual([
      ["preheat@sous-vide-circulator", "135 [degF]"],
      ["cook", "135 [degF]"],
    ]);
  });

  it("the tasting menu: five bath uses at four temperatures take turns on one circulator; the beef can't hold it until dinner", () => {
    const tl = schedule(expand(lib, "menu-chefsteps-tasting"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    const runs = onBath(tl);
    expect(new Set(runs.map((t) => t.settings?.[BATH]))).toEqual(
      new Set(["135 [degF]", "90 Cel", "75 Cel", "95 [degF]"]),
    );
    for (const a of runs)
      for (const b of runs)
        if (a !== b && a.settings?.[BATH] !== b.settings?.[BATH])
          expect(overlap(a, b), `${a.node} / ${b.node}`).toBe(false);
    expect(task(tl, "beef/cook").start).toBeLessThan(-24 * H);
    // The fries' bath (their late steps are placed first) takes the circulator on the day, so the beef ends early
    // and waits past the 2 h imputed for it: reported, not hidden. A search-based placer could find better (#10).
    expect(tl.issues.filter((i) => /but keeps/.test(i) && !/keeps 0 s/.test(i))).toEqual([
      "beef/cook: waits 4 h for beef/pat_dry, but keeps 2 h (imputed: no storage limit is written; set one on the recipe)",
    ]);
    expect(task(tl, "beef/cook").imputedKeep).toBe(2 * H);
    // The sample kitchen's gaps are reported, not hidden (operator, 2026-11-01).
    expect(tl.issues.filter((i) => /the kitchen has no/.test(i))).toEqual([
      "canape/gel/juicer: the kitchen has no juicer",
      "canape/squeeze_bottle: the kitchen has no squeeze-bottle",
      "duck/duck/sealer: the kitchen has no vacuum-sealer",
      "duck/pickled/mandoline: the kitchen has no mandoline",
      "duck/sealer: the kitchen has no vacuum-sealer",
      "duck/duck/processor: the kitchen has no food-processor",
      "beef/ash/grinder: the kitchen has no spice-grinder",
      "batch:demi-glace-beef/stock/cooker: the kitchen has no pressure-cooker",
      "poutine/fries/sealer: the kitchen has no vacuum-sealer",
      "poutine/sauce/sealer: the kitchen has no vacuum-sealer",
    ]);
    // One serve-by time for the whole menu (#32): the two plates that can't wait are made early, and say so.
    expect(tl.issues.filter((i) => /keeps 0 s/.test(i)).map((i) => i.split(":")[0])).toEqual([
      "canape/assemble",
      "poutine/plate_up",
    ]);
  });

  it("two steps at the same temperature share a bath run when nothing else needs the circulator", () => {
    const pair: Implementation = {
      id: "beef-and-duck",
      produces: [
        { port: "beef", product: "boeuf-bourguignon" },
        { port: "duck", product: "duck-breast-cooked" },
      ],
      params: { guests: { kind: "scale", default: "4 {guest}" } },
      nodes: [
        {
          id: "beef",
          kind: "use",
          product: "boeuf-bourguignon",
          qty: "1 {serving} per {guest}",
          measured: "after",
          select: { implementation: "boeuf-bourguignon-chefsteps" },
        },
        {
          id: "duck",
          kind: "use",
          product: "duck-breast-cooked",
          qty: "1 {serving} per {guest}",
          measured: "after",
          select: { implementation: "duck-breast-sous-vide-crumble" },
        },
      ],
      outputs: { beef: { from: "beef" }, duck: { from: "duck" } },
    };
    const l = buildLibrary([...bundles, { format: "recipe-graph/1.0", implementations: [pair] }]);
    const tl = schedule(expand(l, "beef-and-duck"), l, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    const [beef, duck] = [task(tl, "beef/cook"), task(tl, "duck/cook")];
    // The duck goes in while the beef's bath runs, and the bath stays at 135 °F after the beef comes out: one run, one preheat.
    expect(overlap(beef, duck)).toBe(true);
    expect(
      onBath(tl)
        .filter((t) => t.inferred)
        .map((t) => t.settings?.[BATH]),
    ).toEqual(["135 [degF]"]);
    expect(tl.issues.filter((i) => /but keeps/.test(i))).toEqual([]);
  });
});

describe("schedule: imputed storage limits where none is written (#10)", () => {
  const poutine = expand(lib, "poutine-modern");
  const tl = schedule(poutine, lib, { equipment });
  const shift = (paths: readonly string[], by: number): Timeline => ({
    ...tl,
    tasks: tl.tasks.map((t) => (paths.includes(t.node) ? { ...t, start: t.start - by, end: t.end - by } : t)),
  });

  it("as made, a step's output keeps 2 hours (USDA's Danger Zone rule), enforced and labelled imputed", () => {
    const sauce = ["sauce/slice", "sauce/bag", "sauce/cook"];
    expect(validateTimeline(poutine, lib, shift(sauce, H), { equipment }).filter((i) => /keeps 2 h/.test(i))).toEqual(
      [],
    );
    expect(validateTimeline(poutine, lib, shift(sauce, 3 * H), { equipment })).toContain(
      "sauce/cook: waits 3 h for sauce/blend, but keeps 2 h (imputed: no storage limit is written; set one on the recipe)",
    );
  });

  it("a written condition with no max keeps by condition: fridge 3 days, freezer 3 months; written limits are kept as written", () => {
    const duck = expand(lib, "duck-beet-chocolate-chefsteps");
    const dtl = schedule(duck, lib, { equipment });
    const pickle = ["pickled/peel", "pickled/slice", "pickled/brine", "pickled/pickle"];
    const early = (by: number): Timeline => ({
      ...dtl,
      tasks: dtl.tasks.map((t) => (pickle.includes(t.node) ? { ...t, start: t.start - by, end: t.end - by } : t)),
    });
    expect(
      validateTimeline(duck, lib, early(2 * 86400), { equipment }).filter((i) => /pickled\/pickle: waits/.test(i)),
    ).toEqual([]);
    expect(
      validateTimeline(duck, lib, early(4 * 86400), { equipment }).find((i) => /pickled\/pickle: waits/.test(i)),
    ).toMatch(/but keeps 72 h \(imputed/);
    const fries = [
      "fries/peel",
      "fries/cut",
      "fries/brine",
      "fries/bag",
      "fries/cook",
      "fries/dry",
      "fries/heat_oil",
      "fries/blanch_fry",
      "fries/freeze",
    ];
    expect(
      validateTimeline(poutine, lib, shift(fries, 30 * 86400), { equipment }).filter((i) =>
        /fries\/freeze: waits/.test(i),
      ),
    ).toEqual([]);
    // The cheese sauce's "warm water bath" names no max and isn't the fridge or freezer: 2 h.
    expect(
      validateTimeline(poutine, lib, shift(["sauce/slice", "sauce/bag", "sauce/cook", "sauce/blend"], 3 * H), {
        equipment,
      }).find((i) => /sauce\/blend: waits/.test(i)),
    ).toMatch(/keeps 2 h \(imputed/);
  });

  it("the text timeline marks an imputed limit only where the wait uses at least half of it", () => {
    const menu = expand(lib, "menu-chefsteps-tasting");
    const text = renderTimeline(schedule(menu, lib, { equipment }), menu, 19 * 60);
    expect(text).toMatch(/beef\/cook \(cook\).*\(keeps ≤ 2 h, imputed\)/);
    expect(text).not.toMatch(/poutine\/sauce\/cook \(cook\).*imputed/);
  });
});

describe("schedule: multi-day plated dishes (plated.json, #126)", () => {
  const D = 86400;
  const keeps = (tl: Timeline) => tl.issues.filter((i) => /but keeps/.test(i) && !/keeps 0 s/.test(i));

  it("jelly of quail: the 24-36 h thaw filtration runs overnight two days out, and the parfait sets a full day before serving", () => {
    const tl = schedule(expand(lib, "jelly-of-quail-fat-duck"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(keeps(tl)).toEqual([]);
    const filter = task(tl, "jelly/filter");
    expect(filter.range).toEqual({ min: 24 * H, max: 36 * H });
    expect(filter.end - filter.start).toBe(30 * H);
    // After the filtration: reduce, chill, and a 12 h herb infusion before the jelly is set.
    expect(filter.end).toBeLessThanOrEqual(task(tl, "jelly/infuse").start);
    expect(task(tl, "jelly/infuse").end - task(tl, "jelly/infuse").start).toBe(12 * H);
    expect(task(tl, "jelly/bouillon/strain").end).toBeLessThanOrEqual(task(tl, "jelly/pressure").start);
    expect(task(tl, "jelly/bouillon/blanch").start).toBeLessThan(-2 * D);
    // The parfait marinates 24 h, then sets at least 24 h in the fridge.
    expect(task(tl, "parfait/marinate").end - task(tl, "parfait/marinate").start).toBe(24 * H);
    expect(task(tl, "parfait/set").start).toBeLessThanOrEqual(-24 * H);
    expect(task(tl, "serve").end).toBe(0);
  });

  it("gazpacho: the ice cream base matures overnight (8-24 h) before it is churned", () => {
    const tl = schedule(expand(lib, "red-cabbage-gazpacho-mustard-ice-cream-fat-duck"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(keeps(tl)).toEqual([]);
    const mature = task(tl, "ice_cream/mature");
    expect(mature.range).toEqual({ min: 8 * H, max: 24 * H });
    expect(mature.end - mature.start).toBe(16 * H);
    expect(mature.end).toBeLessThanOrEqual(task(tl, "ice_cream/churn").start);
    expect(task(tl, "pour").end).toBe(0);
  });

  it("venison: two 8-hour veal stock extractions; the first waits in the fridge through the second", () => {
    const tl = schedule(expand(lib, "venison-granola-alinea"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(task(tl, "sauce/stock/first").end - task(tl, "sauce/stock/first").start).toBe(8 * H);
    expect(task(tl, "sauce/stock/second").start).toBeGreaterThanOrEqual(task(tl, "sauce/stock/first_strain").end);
    // The source says only "reserve"; the operator put it in the fridge (2026-11-01), so the 8-hour wait is within its imputed 3 days.
    expect(keeps(tl)).toEqual([]);
  });
});

describe("schedule: the tortillas pipeline (#440)", () => {
  const exp = expand(lib, "tortillas-buttermilk-bacon-fat");
  // Without the technique lexicon an intermittent step costs the cook nothing.
  const opts = { equipment, lexicon: loadLexicon() };
  const tl = schedule(exp, lib, opts);

  it("rolls the next tortilla while one cooks", () => {
    const roll = task(tl, "roll");
    const cook = task(tl, "cook");
    // 2-3 min of rolling and 2 min in the pan per tortilla, two 15 s checks of it: one
    // leaves every 181 s (3 min, plus the second that keeps the rounded loads within one cook).
    expect(cook.start - roll.start).toBe(2.5 * M);
    expect(roll.end - roll.start).toBe(7 * 181 + 2.5 * M);
    expect(cook.end - cook.start).toBe(7 * 181 + 2 * M);
    expect([roll.load, cook.load]).toEqual([83, 17]);
    expect(cook.end).toBe(0);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
  });
});

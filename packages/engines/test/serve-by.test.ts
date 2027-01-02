// Target: packages/engines/test/serve-by.test.ts
import { productId, techniqueId } from "./references.ts";
import { execFileSync } from "node:child_process";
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
import { type Timeline, replan, schedule, scheduleProblem, validateTimeline } from "../src/schedule/index.ts";

const root = join(import.meta.dirname, "../../..");
const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(root, "fixtures/recipes");
const lib = buildLibrary(
  readdirSync(fixtures)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(read(join(fixtures, f)))),
);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const equipment = {
  kitchen: resolveEquipment(EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))), registry),
  registry,
};

const H = 3600;
const M = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;

describe("schedule (#32): a serve-by time for each output of the menu", () => {
  const menu = expand(lib, "menu-fall-dinner");
  // Soup at 19:00, risotto and biscuits at 19:25, dessert at 20:00 (T).
  const serveBy = { soup: -H, main: -35 * M, biscuits: -35 * M, dessert: 0 };
  const tl = schedule(menu, lib, { equipment, serveBy });

  it("the soup is served by its own time", () => {
    expect(task(tl, "soup/serve").end).toBeLessThanOrEqual(-H);
  });

  it("the risotto is served at its own time, its cooking under way while the soup is eaten", () => {
    expect(task(tl, "main/serve").end).toBe(serveBy.main);
    expect(task(tl, "main/cook").end).toBeGreaterThan(task(tl, "soup/serve").end);
    expect(task(tl, "main/finish").end).toBeGreaterThan(-H);
  });

  it("the biscuits come out in time for their serve-by", () => {
    expect(task(tl, "biscuits/cool").end).toBeLessThanOrEqual(-35 * M);
  });

  it("starts the pie hours before dessert to allow for chilling and cooling", () => {
    expect(task(tl, "plate_dessert").end).toBeLessThanOrEqual(0);
    expect(task(tl, "plate_dessert").start).toBeGreaterThanOrEqual(-10 * M);
    expect(task(tl, "dessert/dough/base").start).toBeLessThan(-5 * H);
    expect(task(tl, "dessert/dough/chill").range).toEqual({ min: 2 * H });
    expect(task(tl, "dessert/cool").range).toEqual({ min: 2 * H, max: 3 * H });
  });

  it("makes the pie dough in the morning when the cook returns five hours before dessert", () => {
    const available = [
      [-12 * H, -8 * H],
      [-5 * H, 0],
    ] as const;
    const opts = { equipment, serveBy, available };
    const early = schedule(menu, lib, opts);
    expect(validateTimeline(menu, lib, early, opts)).toEqual([]);
    expect(task(early, "dessert/dough/base").start).toBeLessThan(-8 * H);
    expect(task(early, "dessert/dough/chill").stored).toBe("fridge, wrapped");
    expect(task(early, "dessert/roll").start).toBeGreaterThanOrEqual(-5 * H);
  });

  it("keeps the pie's share of the split cream in the fridge while it waits for dessert", () => {
    const soft = task(tl, "batch:whipped-cream-electric-mixer/high@soft");
    expect(soft.end).toBeLessThan(task(tl, "plate_dessert").start);
    expect(task(tl, "plate_dessert").start - soft.end).toBeLessThanOrEqual(2 * H);
    expect(soft.stored).toBe("fridge");
    const problem = scheduleProblem(menu, lib, { equipment, serveBy });
    expect(problem.tasks.find((t) => t.node === soft.node)?.storage).toEqual([
      { condition: "fridge", max: 2 * H, imputed: false },
    ]);
    const { stored: _stored, ...unrefrigerated } = soft;
    const edited = { ...tl, tasks: tl.tasks.map((t) => (t === soft ? unrefrigerated : t)) };
    expect(validateTimeline(menu, lib, edited, { equipment, serveBy })).toEqual([
      `${soft.node}: waiting requires a listed storage condition`,
    ]);
  });

  it("validateTimeline reports nothing the schedule didn't, and no order or over-booking breaks", () => {
    for (const issue of validateTimeline(menu, lib, tl, { equipment, serveBy })) expect(tl.issues).toContain(issue);
    expect(tl.issues.filter((i) => /ends after|over-books|starts before/.test(i))).toEqual([]);
  });

  it("with no serveBy, or every output at T, the timeline is the one it was", () => {
    const plain = schedule(menu, lib, { equipment });
    expect(schedule(menu, lib, { equipment, serveBy: {} })).toEqual(plain);
    expect(schedule(menu, lib, { equipment, serveBy: { soup: 0, main: 0 } })).toEqual(plain);
  });
});

/** A two-output recipe: a stew that keeps 30 min, and a salad. */
const twoOutputs = () => {
  const op = (id: string, extra: object = {}) => ({
    id,
    kind: "op",
    technique: techniqueId("mix"),
    text: id,
    time: { attention: "active", duration: "10 min" },
    ...extra,
  });
  const impl = Implementation.parse({
    id: "two",
    produces: [
      { port: "stew", product: productId("water") },
      { port: "salad", product: productId("water") },
    ],
    params: {},
    nodes: [op("stew", { storage: [{ max: "30 min" }] }), op("salad")],
    outputs: { stew: { from: "stew" }, salad: { from: "salad" } },
  });
  const own = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  return { lib: own, exp: expand(own, "two") };
};

describe("schedule (#32): serve-by rules", () => {
  const two = twoOutputs();

  it("a step ends by its own output's time", () => {
    const tl = schedule(two.exp, two.lib, { serveBy: { stew: -H } });
    expect(task(tl, "stew").end).toBe(-H);
    expect(task(tl, "salad").end).toBe(0);
  });

  it("validateTimeline reports a step that ends after its output is served", () => {
    const tl = schedule(two.exp, two.lib);
    expect(validateTimeline(two.exp, two.lib, tl, { serveBy: { stew: -H } })).toEqual(["stew: ends after serving"]);
  });

  it("a storage limit counts from the output's own time", () => {
    const serveBy = { stew: -H };
    const tl = schedule(two.exp, two.lib, { serveBy });
    // 1 h before T, past the 30 min it keeps, but served as soon as it's made.
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(two.exp, two.lib, tl, { serveBy })).toEqual([]);
    expect(validateTimeline(two.exp, two.lib, tl)).toEqual(["stew: ready 1 h before serving, but keeps 30 min"]);
  });

  it("replan counts lateness from the output's own time", () => {
    const serveBy = { stew: -H };
    const tl = schedule(two.exp, two.lib, { serveBy });
    const late = replan(two.exp, two.lib, tl, { now: -H, done: [], running: [] }, { serveBy });
    expect(task(late, "stew").end).toBe(-50 * M);
    expect(late.issues).toEqual(["stew: ends 10 min after serving"]);
  });

  it("a step that makes two outputs ends by the earlier one's time", () => {
    const impl = Implementation.parse({
      id: "shared",
      produces: [
        { port: "first", product: productId("water") },
        { port: "second", product: productId("water") },
      ],
      params: {},
      nodes: [
        {
          id: "both",
          kind: "op",
          technique: techniqueId("mix"),
          text: "both",
          time: { attention: "active", duration: "10 min" },
        },
      ],
      outputs: { first: { from: "both" }, second: { from: "both" } },
    });
    const own = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(own, "shared");
    for (const serveBy of [
      { first: -H, second: -30 * M },
      { first: -30 * M, second: -H },
    ])
      expect(task(schedule(exp, own, { serveBy }), "both").end).toBe(-H);
  });

  it("an output name the recipe doesn't have, or a time after T, is an issue", () => {
    const tl = schedule(two.exp, two.lib, { serveBy: { soup: -H, salad: 60 } });
    expect(tl.issues).toEqual(
      expect.arrayContaining(['serve-by: no output "soup"', 'serve-by: "salad" is after the deadline']),
    );
    // Both are then served at T, so the timeline is the one without serveBy.
    expect(tl.tasks).toEqual(schedule(two.exp, two.lib).tasks);
  });
});

describe("hon schedule --serve-by port=HH:MM (#32)", () => {
  const hon = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [join(root, "packages/engines/src/cli.ts"), "schedule", "menu-fall-dinner", ...args],
      {
        cwd: root,
        encoding: "utf8",
      },
    );

  it("exports only JSON with the selected mode, previous-day start and named deadlines", () => {
    const out = hon(
      "--export-problem",
      "--mode",
      "relaxed",
      "--start",
      "21:00",
      "--serve-by",
      "20:00",
      "--serve-by",
      "soup=19:00",
    );
    expect(parseStrictJson(out)).toMatchObject({
      mode: "relaxed",
      windows: [[-23 * H, 0]],
      cook: 100,
      tasks: expect.arrayContaining([
        expect.objectContaining({ node: "soup/serve", deadline: expect.objectContaining({ at: -H }) }),
        expect.objectContaining({ node: "plate_dessert", deadline: expect.objectContaining({ at: 0 }) }),
      ]),
    });
  });

  it("takes the latest time given as the deadline and serves each named output at its own", () => {
    const out = hon(
      "--serve-by",
      "soup=19:00",
      "--serve-by",
      "main=19:25",
      "--serve-by",
      "biscuits=19:25",
      "--serve-by",
      "dessert=20:00",
    );
    expect(out).toContain("serve by 20:00;");
    expect(out).toMatch(/–19:00\s.*soup\/serve/);
  });

  it("a plain HH:MM is the time for every output not named", () => {
    const out = hon("--serve-by", "20:00", "--serve-by", "soup=19:00");
    expect(out).toContain("serve by 20:00;");
    expect(out).toMatch(/–19:00\s.*soup\/serve/);
    expect(out).toMatch(/–20:00\s.*plate_dessert/);
  });
});

// Target: packages/engines/test/schedule-windows.test.ts
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EquipmentSnapshot, EquipmentTypes, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type ScheduleOptions, type Timeline, schedule, validateTimeline } from "../src/schedule/index.ts";

const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(
  EquipmentTypes.parse(parseStrictJson(readFileSync(join(ref, "equipment-types.json"), "utf8"))).equipment_types,
);
/** A kitchen with one of each item; `override` sets the household's `unattended`. */
const kitchen = (override: Readonly<Record<string, boolean>> = {}) =>
  resolveEquipment(
    EquipmentSnapshot.parse({
      format: "recipe-graph/2.0",
      id: "k",
      name: "K",
      items: ["oven", "pressure-cooker", "bowl"].map((type) => ({
        type: equipmentId(type),
        count: 1,
        ...(override[type] === undefined ? {} : { unattended: override[type] }),
      })),
    }),
    registry,
  );
const equipment = { kitchen: kitchen(), registry };

const H = 3600;
const M = 60;
const op = (id: string, extra: object) => ({ id, kind: "op", technique: techniqueId("mix"), text: id, ...extra });
const active = (id: string, extra: object = {}) =>
  op(id, { time: { attention: "active", duration: "10 min" }, ...extra });
const passive = (id: string, duration: string, extra: object) =>
  op(id, { time: { attention: "passive", duration }, ...extra });

/** A one-recipe library whose output is the last node. */
const build = (nodes: ReturnType<typeof op>[]) => {
  const impl = Implementation.parse({
    id: "windows",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    equipment: {
      oven: { type: equipmentId("oven") },
      cooker: { type: equipmentId("pressure-cooker") },
      bowl: { type: equipmentId("bowl") },
    },
    nodes,
    outputs: { out: { from: nodes.at(-1)!.id } },
  });
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  return { lib, exp: expand(lib, "windows") };
};
const plan = (nodes: ReturnType<typeof op>[], opts: ScheduleOptions): Timeline => {
  const { lib, exp } = build(nodes);
  return schedule(exp, lib, { equipment, ...opts });
};
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;
const away = (tl: Timeline, node: string) =>
  tl.issues.filter((i) => i.startsWith(`${node}: `) && /cook is away/.test(i));

const chill = (duration: string) => [
  active("prep"),
  passive("chill", duration, { in: ["prep"], uses: ["bowl"] }),
  active("portion", { in: ["chill"] }),
];
const overnight = [
  [-20 * H, -19 * H],
  [-1 * H, 0],
] as const;

describe("several availability windows (#310)", () => {
  it("a 2 to 24 h chill stretches across a night", () => {
    const tl = plan(chill("2-24 h"), { available: overnight });
    const c = task(tl, "chill");
    expect(c.start).toBeGreaterThanOrEqual(-20 * H);
    expect(c.start).toBeLessThanOrEqual(-19 * H);
    expect(c.end).toBeGreaterThanOrEqual(-1 * H);
    expect(c.end - c.start).toBeLessThanOrEqual(24 * H);
    expect(task(tl, "prep").end).toBeLessThanOrEqual(-19 * H);
    expect(task(tl, "portion").start).toBeGreaterThanOrEqual(-1 * H);
    expect(tl.issues).toEqual([]);
  });

  it("an open-ended chill stretches too", () => {
    const tl = plan(chill(">=2 h"), { available: overnight });
    const c = task(tl, "chill");
    expect(c.start).toBeLessThanOrEqual(-19 * H);
    expect(c.end).toBeGreaterThanOrEqual(-1 * H);
    expect(tl.issues).toEqual([]);
  });

  it("keeps the typical duration when one window holds it", () => {
    const tl = plan(chill("2-24 h"), { available: [[-24 * H, 0]] });
    const c = task(tl, "chill");
    expect(c.end - c.start).toBe(13 * H);
    expect(tl.issues).toEqual([]);
  });

  it("doesn't stretch past the range's maximum: an issue", () => {
    const tl = plan(chill("2-4 h"), { available: overnight });
    const c = task(tl, "chill");
    expect(c.end - c.start).toBeLessThanOrEqual(4 * H);
    expect(tl.issues.some((i) => /cook is away|outside the availability windows|, but keeps /.test(i))).toBe(true);
  });

  const bake = [
    active("prep"),
    passive("bake", "25 min", { technique: techniqueId("bake"), in: ["prep"], uses: ["oven"] }),
  ];
  const short = [
    [-2 * H, -105 * M],
    [-5 * M, 0],
  ] as const;

  it("a 25-minute bake across a gap is an issue: the oven can't be left on", () => {
    expect(plan(bake, { available: short }).issues).toContain(
      "bake: can't be left unattended, but runs while the cook is away",
    );
  });

  it("a household that leaves its oven on still has to take the bake out", () => {
    const tl = plan(bake, { available: short, equipment: { kitchen: kitchen({ oven: true }), registry } });
    expect(away(tl, "bake")).toHaveLength(1);
    expect(tl.issues.some((i) => i.includes("can't be left unattended"))).toBe(false);
  });

  const braise = [
    active("prep"),
    passive("braise", "8 h", { technique: techniqueId("braise"), in: ["prep"], uses: ["cooker"] }),
  ];
  const workday = [
    [-9 * H, -(8 * H + 45 * M)],
    [-90 * M, 0],
  ] as const;

  it("a slow-cooker step runs through a workday", () => {
    const tl = plan(braise, { available: workday });
    const b = task(tl, "braise");
    expect(b.start).toBeLessThanOrEqual(-(8 * H + 45 * M));
    expect(b.end).toBeGreaterThanOrEqual(-90 * M);
    expect(b.end - b.start).toBe(8 * H);
    expect(tl.issues).toEqual([]);
  });

  it("a technique that is never unattended can't run through it", () => {
    const lexicon = {
      contentId: "sha256-x",
      techniques: new Map([[techniqueId("braise"), { never_unattended: true as const }]]),
    };
    expect(plan(braise, { available: workday, lexicon }).issues).toContain(
      "braise: can't be left unattended, but runs while the cook is away",
    );
  });

  it("nor can a household that will not leave its cooker", () => {
    const own = { kitchen: kitchen({ "pressure-cooker": false }), registry };
    expect(plan(braise, { available: workday, equipment: own }).issues).toContain(
      "braise: can't be left unattended, but runs while the cook is away",
    );
  });

  const two = [active("prep", { storage: [{ max: "1 d" }] }), active("serve", { in: ["prep"] })];
  const evenings = [
    [-3 * H, -(2 * H + 50 * M)],
    [-10 * M, 0],
  ] as const;

  it.each(["jit", "relaxed"] as const)("hands-on steps each lie inside one window (%s)", (mode) => {
    const tl = plan(two, { available: evenings, mode });
    expect([task(tl, "prep").start, task(tl, "prep").end]).toEqual([-3 * H, -(2 * H + 50 * M)]);
    expect([task(tl, "serve").start, task(tl, "serve").end]).toEqual([-10 * M, 0]);
    expect(tl.issues).toEqual([]);
  });

  it("validateTimeline checks a timeline against the windows", () => {
    const { lib, exp } = build(two);
    const tl = schedule(exp, lib, { equipment });
    expect(validateTimeline(exp, lib, tl, { equipment, available: evenings })).toContain(
      "prep: needs the cook, but runs outside the availability windows",
    );
  });

  it("windows may be given in any order", () => {
    const reversed = [evenings[1], evenings[0]] as const;
    expect(plan(two, { available: reversed }).tasks).toEqual(plan(two, { available: evenings }).tasks);
  });

  it("windows that touch count as one", () => {
    const tl = plan([op("long", { time: { attention: "active", duration: "20 min" } })], {
      available: [
        [-20 * M, -10 * M],
        [-10 * M, 0],
      ],
    });
    expect(tl.issues).toEqual([]);
  });

  it("a hands-on step no window holds is an issue", () => {
    const tl = plan([op("long", { time: { attention: "active", duration: "20 min" } })], {
      available: [
        [-40 * M, -30 * M],
        [-10 * M, 0],
      ],
    });
    expect(tl.issues).toContain("long: needs the cook, but runs outside the availability windows");
  });
});

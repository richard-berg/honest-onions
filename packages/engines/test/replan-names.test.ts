// Target: packages/engines/test/replan-names.test.ts
// replan() keeps the plan's names for moves and hand-washes.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { replan, schedule, startPrerequisites, validateTimeline } from "../src/schedule/index.ts";
import type { StationData, Task, Timeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const ref = join(import.meta.dirname, "../../reference-data");
const lib = buildLibrary(
  readdirSync(fixtures)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(read(join(fixtures, f)))),
);
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);

function stations(): StationData {
  const doc = read(join(ref, "stations.json")) as {
    stations: { id: string; equipment: string[] }[];
    move: string;
    wash: string;
    raw_products: string[];
    tethered_techniques: string[];
  };
  return {
    stations: doc.stations,
    move: doc.move,
    wash: doc.wash,
    rawProducts: doc.raw_products,
    tetheredTechniques: doc.tethered_techniques,
  };
}
const opts = { equipment: { kitchen, registry }, stations: stations() };

const exp = expand(lib, "cornbread-brown-butter");
const plan = schedule(exp, lib, opts);
const starts = (tl: Timeline, kind: "move" | "wash", target: string) =>
  tl.tasks.filter((t) => t.kind === kind && t.target === target).map((t) => [t.node, t.start]);
const asDone = (t: Task) => ({ node: t.node, start: t.start, end: t.end });

/** Everything goes to plan until `move@stove`, walked in 5 s; the next step starts at once; replan 10 s later. */
function early() {
  const move = plan.tasks.find((t) => t.node === "move@stove");
  if (move === undefined) throw new Error("the plan has no move@stove");
  const next = plan.tasks.filter((t) => t.kind === "step" && t.start >= move.end).sort((a, b) => a.start - b.start)[0];
  if (next === undefined) throw new Error("no step follows the move");
  const walked = move.start + 5;
  const now = walked + 10;
  const done = [
    ...plan.tasks.filter((t) => t.node !== "move@stove" && t.end <= move.start).map(asDone),
    { node: "move@stove", start: move.start, end: walked },
  ];
  return replan(exp, lib, plan, { now, done, running: [{ node: next.node, start: walked }] }, opts);
}

describe("replan() names moves and washes as the plan did (#451)", () => {
  it("starts from the planned moves these tests assume", () => {
    expect(starts(plan, "move", "stove")).toEqual([
      ["move@stove", -2355],
      ["move@stove#2", -2220],
      ["move@stove#3", -2100],
    ]);
  });

  it("keeps the later moves' names when an early one is already done", () => {
    expect(starts(early(), "move", "stove")).toEqual([
      ["move@stove#2", -2220],
      ["move@stove#3", -2100],
    ]);
  });

  it("never names a move the cook has finished", () => {
    expect(early().tasks.map((t) => t.node)).not.toContain("move@stove");
  });

  it("keeps a later hand-wash's name when the first is already done", () => {
    const pie = expand(lib, "lemon-chiffon-pie");
    const before = schedule(pie, lib, opts);
    const first = before.tasks.find((t) => t.node === "wash@sink");
    if (first === undefined) throw new Error("the plan has no wash@sink");
    const next = before.tasks
      .filter((t) => t.kind === "step" && t.start >= first.end)
      .sort((a, b) => a.start - b.start)[0];
    if (next === undefined) throw new Error("no step follows the wash");
    const washed = first.start + 5;
    const done = [
      ...before.tasks.filter((t) => t.node !== "wash@sink" && t.end <= first.start).map(asDone),
      { node: "wash@sink", start: first.start, end: washed },
    ];
    const running = [{ node: next.node, start: washed }];
    const after = replan(pie, lib, before, { now: washed + 10, done, running }, opts);
    expect(starts(before, "wash", "sink")).toEqual([
      ["wash@sink", -16125],
      ["wash@sink#2", -16050],
    ]);
    expect(starts(after, "wash", "sink")).toEqual([["wash@sink#2", -16075]]);
  });
});

it("requires the inferred preheat to finish before the beets can roast", () => {
  const beets = expand(lib, "beets-roasted-whole");
  const before = schedule(beets, lib, opts);
  const heat = before.tasks.find((t) => t.kind === "preheat");
  if (!heat) throw new Error("Missing preheat");
  expect(startPrerequisites(beets, lib, before, opts).get("roast")).toEqual([heat.node]);
});

it.each([
  ["beets-roasted-whole", "preheat", undefined],
  ["cornbread-brown-butter", "move", "stove"],
  ["lemon-chiffon-pie", "wash", "sink"],
] as const)("checks %s's inferred %s against its owner's windows", (id, kind, destination) => {
  const expanded = expand(lib, id);
  const before = schedule(expanded, lib, opts);
  const target = before.tasks.find((t) => t.kind === kind && (destination === undefined || t.target === destination));
  if (!target) throw new Error("Missing " + kind);
  const people = {
    assigned: new Map(before.tasks.map((t) => [t.node, t === target ? "Ada" : "Ben"])),
    available: new Map([
      ["Ada", [[target.end, 0]]],
      ["Ben", []],
    ] as const),
  };
  const issues = validateTimeline(expanded, lib, before, { ...opts, people });
  const expected = target.load
    ? "needs the cook, but runs outside the availability windows"
    : "can't be left unattended, but runs while the cook is away";
  expect(issues).toContain(`Ada: ${target.node}: ${expected}`);
  const next = replan(expanded, lib, before, { now: -86400, done: [], running: [] }, { ...opts, people });
  expect(next.tasks.find((t) => t.node === target.node)?.assignment).toEqual({ person: "Ada", unavailable: true });
  expect(next.issues).toContain(`Ada: ${target.node}: ${expected}`);
  expect(
    validateTimeline(expanded, lib, next, { ...opts, people }).filter((issue) => issue.includes("differs")),
  ).toEqual([]);
});

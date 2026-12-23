import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { combineCooks, replan, schedule, validateTimeline } from "../src/schedule/index.ts";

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
const soup = expand(lib, "french-onion-soup");
const pancakes = expand(lib, "pancakes-light-fluffy");

describe("combineCooks (#413)", () => {
  it("puts each Cook's nodes and outputs under its name, so the same recipe can be made twice", () => {
    const { expansion, serveBy } = combineCooks([
      { name: "mon", expansion: soup, serveAt: -24 * H },
      { name: "tue", expansion: soup },
    ]);
    expect(expansion.nodes).toHaveLength(2 * soup.nodes.length);
    expect(new Set(expansion.nodes.map((n) => n.path)).size).toBe(expansion.nodes.length);
    const paths = new Set(expansion.nodes.map((n) => n.path));
    for (const x of expansion.nodes)
      for (const from of x.inputs.map((e) => e.from)) expect(paths.has(from.split(".")[0]!)).toBe(true);
    expect(Object.keys(expansion.outputs)).toEqual(["mon/out", "tue/out"]);
    expect(serveBy).toEqual({ "mon/out": -24 * H });
  });

  it("takes an output's own serve-by over the Cook's, and leaves an unknown port for schedule to report", () => {
    const { expansion, serveBy } = combineCooks([
      { name: "mon", expansion: soup, serveAt: -24 * H, serveBy: { out: -25 * H, nope: 0 } },
    ]);
    expect(serveBy).toEqual({ "mon/out": -25 * H, "mon/nope": 0 });
    expect(schedule(expansion, lib, { serveBy }).issues).toContain('serve-by: no output "mon/nope"');
  });

  it("rejects no Cooks, a repeated name, and a name that would break a path", () => {
    expect(() => combineCooks([])).toThrow("no cooks");
    const twice = { name: "mon", expansion: soup };
    expect(() => combineCooks([twice, twice])).toThrow('two cooks named "mon"');
    for (const name of ["", "a/b", "a.b", "Mon", "move@stove"])
      expect(() => combineCooks([{ name, expansion: soup }])).toThrow("bad name");
  });
});

/** T is Tuesday's dinner. Sunday has one long window; Monday and Tuesday have two hours before dinner. */
describe("a week's dinners with one long prep window (#413)", () => {
  const sunday: [number, number] = [-56 * H, -48 * H];
  const monday: [number, number] = [-26 * H, -24 * H];
  const tuesday: [number, number] = [-2 * H, 0];
  const { expansion, serveBy } = combineCooks([
    { name: "mon", expansion: soup, serveAt: -24 * H },
    { name: "tue", expansion: pancakes },
  ]);
  const opts = { equipment, serveBy, available: [sunday, monday, tuesday] };
  const timeline = schedule(expansion, lib, opts);
  const within = (node: string, [from, to]: [number, number]) => {
    const task = timeline.tasks.find((t) => t.node === node)!;
    expect(task.start, node).toBeGreaterThanOrEqual(from);
    expect(task.end, node).toBeLessThanOrEqual(to);
    return task;
  };

  it("bakes the onions on Sunday, since they keep and the bake doesn't fit Monday", () => {
    expect(within("mon/bake_ajar", sunday).stored).toBe("fridge");
    within("mon/bake_covered", sunday);
  });

  it("leaves the rest of the soup for Monday", () => {
    for (const node of ["mon/brown", "mon/simmer", "mon/season", "mon/broil"]) within(node, monday);
  });

  it("leaves the pancakes, which don't keep, for Tuesday", () => {
    const steps = timeline.tasks.filter((t) => t.node.startsWith("tue/"));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) within(step.node, tuesday);
  });

  it("breaks no constraint, and replans as one timeline", () => {
    expect(validateTimeline(expansion, lib, timeline, opts)).toEqual([]);
    expect(replan(expansion, lib, timeline, { now: -57 * H, done: [], running: [] }, opts).tasks).toEqual(
      timeline.tasks,
    );
  });
});

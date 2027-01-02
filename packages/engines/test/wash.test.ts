// Target: packages/engines/test/wash.test.ts
// Hand-washing after raw food (#422): an inferred task between a step with a raw input and the cook's next step.
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { renderTimeline, replan, schedule, startPrerequisites, validateTimeline } from "../src/schedule/index.ts";
import type { StationData, Timeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const ref = join(import.meta.dirname, "../../reference-data");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);

function stations(times: { wash?: string; move?: string } = {}): StationData {
  const doc = read(join(ref, "stations.json")) as {
    stations: { id: string; equipment: string[] }[];
    raw_products: string[];
  };
  return {
    stations: doc.stations,
    move: times.move ?? "~30 s",
    wash: times.wash ?? "~30 s",
    rawProducts: doc.raw_products,
    tetheredTechniques: [],
  };
}

const equipment = {
  board: { type: equipmentId("cutting-board") },
  skillet: { type: equipmentId("skillet") },
  colander: { type: equipmentId("colander") },
};

const five = { attention: "active", duration: "5 min" };
const input = (id: string, product: string) => ({ id, kind: "input", product: productId(product), qty: "1" });
const op = (id: string, from: readonly string[], uses: readonly string[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("stir"),
  in: from,
  uses,
  text: "Stir.",
  time: five,
  ...extra,
});

/** A one-output recipe from these nodes; the last one makes the output. */
function recipe(nodes: readonly { readonly id: string }[]) {
  const bundle = Bundle.parse({
    format: "recipe-graph/2.0",
    products: [{ id: productId("test-thigh"), slug: "test-thigh", name: "Test thigh", is_a: [productId("poultry")] }],
    implementations: [
      {
        id: "raw-walk",
        produces: [{ port: "out", product: productId("water") }],
        params: {},
        equipment,
        nodes,
        outputs: { out: { from: nodes[nodes.length - 1]?.id } },
      },
    ],
  });
  const l = buildLibrary([...bundles, bundle]);
  return { l, exp: expand(l, "raw-walk") };
}

const times = (tl: Timeline) => tl.tasks.map((t) => [t.node, t.start, t.end]);
const washes = (tl: Timeline) => tl.tasks.filter((t) => t.kind === "wash");

/** Chop on the board, then fry in the skillet: counter, then stove. */
const chopThenFry = (product: string) =>
  recipe([input("food", product), op("chop", ["food"], ["board"]), op("fry", ["chop"], ["skillet"])]);

describe("hand-washing after raw food (#422)", () => {
  it("washes after a step with a raw input, then walks to the next station", () => {
    const { l, exp } = chopThenFry("egg");
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual([
      ["chop", -660, -360],
      ["wash@sink", -360, -330],
      ["move@stove", -330, -300],
      ["fry", -300, 0],
    ]);
    const required = startPrerequisites(exp, l, tl, { stations: stations() });
    expect(required.get("wash@sink")).toEqual(["chop"]);
    expect(required.get("move@stove")).toEqual(["wash@sink"]);
    expect(required.get("fry")).toContain("move@stove");
    expect(washes(tl)[0]).toMatchObject({
      load: 100,
      kind: "wash",
      resources: ["cook"],
      range: { min: 30, max: 30 },
    });
    expect(tl.goals.S).toBe(660);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, l, tl, { stations: stations() })).toEqual([]);
  });

  it("washes before a next step at the same station too", () => {
    const { l, exp } = recipe([input("egg", "egg"), op("chop", ["egg"], ["board"]), op("mince", ["chop"], ["board"])]);
    expect(times(schedule(exp, l, { stations: stations() }))).toEqual([
      ["chop", -630, -330],
      ["wash@sink", -330, -300],
      ["mince", -300, 0],
    ]);
  });

  it("takes the wash time from the station data", () => {
    const { l, exp } = chopThenFry("egg");
    expect(times(schedule(exp, l, { stations: stations({ wash: "2 min" }) }))).toEqual([
      ["chop", -750, -450],
      ["wash@sink", -450, -330],
      ["move@stove", -330, -300],
      ["fry", -300, 0],
    ]);
  });

  it("adds no wash when the wash time is zero", () => {
    const { l, exp } = chopThenFry("egg");
    expect(times(schedule(exp, l, { stations: stations({ wash: "0 s" }) }))).toEqual([
      ["chop", -630, -330],
      ["move@stove", -330, -300],
      ["fry", -300, 0],
    ]);
  });

  it("washes even when the move time is zero", () => {
    const { l, exp } = chopThenFry("egg");
    expect(times(schedule(exp, l, { stations: stations({ move: "0 s" }) }))).toEqual([
      ["chop", -630, -330],
      ["wash@sink", -330, -300],
      ["fry", -300, 0],
    ]);
  });

  it("counts a Product that is a kind of a raw one", () => {
    const { l, exp } = chopThenFry("test-thigh");
    expect(washes(schedule(exp, l, { stations: stations() })).map((t) => t.node)).toEqual(["wash@sink"]);
  });

  it("adds no wash for food that is not raw", () => {
    const { l, exp } = chopThenFry("water");
    expect(washes(schedule(exp, l, { stations: stations() }))).toEqual([]);
  });

  it("washes after a raw step that has no station", () => {
    const { l, exp } = recipe([input("egg", "egg"), op("season", ["egg"], []), op("fry", ["season"], ["skillet"])]);
    expect(times(schedule(exp, l, { stations: stations() }))).toEqual([
      ["season", -630, -330],
      ["wash@sink", -330, -300],
      ["fry", -300, 0],
    ]);
  });

  it("does not follow raw food through a step that was made from it", () => {
    const { l, exp } = recipe([
      input("egg", "egg"),
      op("chop", ["egg"], ["board"]),
      op("fry", ["chop"], ["skillet"]),
      op("drain", ["fry"], ["colander"]),
    ]);
    expect(times(schedule(exp, l, { stations: stations() }))).toEqual([
      ["chop", -990, -690],
      ["wash@sink", -690, -660],
      ["move@stove", -660, -630],
      ["fry", -630, -330],
      ["move@sink", -330, -300],
      ["drain", -300, 0],
    ]);
  });

  it("numbers a second wash", () => {
    const { l, exp } = recipe([
      input("egg", "egg"),
      input("more", "egg"),
      op("chop", ["egg"], ["board"]),
      op("fry", ["chop", "more"], ["skillet"]),
      op("slice", ["fry"], ["board"]),
    ]);
    expect(washes(schedule(exp, l, { stations: stations() })).map((t) => t.node)).toEqual(["wash@sink", "wash@sink#2"]);
  });

  it("adds no wash after the last hands-on step", () => {
    const { l, exp } = recipe([input("egg", "egg"), op("fry", ["egg"], ["skillet"])]);
    expect(times(schedule(exp, l, { stations: stations() }))).toEqual([["fry", -300, 0]]);
  });

  it("adds no wash after a step the cook has no hand in", () => {
    const { l, exp } = recipe([
      input("egg", "egg"),
      op("rest", ["egg"], [], { time: { attention: "passive", duration: "10 min" } }),
      op("fry", ["rest"], ["skillet"]),
    ]);
    expect(washes(schedule(exp, l, { stations: stations() }))).toEqual([]);
  });

  it("leaves steps that may not wait back to back, with no wash and no issue", () => {
    const { l, exp } = recipe([
      input("egg", "egg"),
      op("drain", ["egg"], ["colander"], { storage: [{ max: "0 s" }] }),
      op("toss", ["drain"], ["skillet"]),
    ]);
    const tl = schedule(exp, l, { stations: stations() });
    expect(times(tl)).toEqual(times(schedule(exp, l)));
    expect(tl.issues).toEqual(schedule(exp, l).issues);
  });

  it("replans a late raw step with its wash and move, after now", () => {
    const { l, exp } = chopThenFry("egg");
    const tl = schedule(exp, l, { stations: stations() });
    const late = replan(
      exp,
      l,
      tl,
      { now: -200, done: [{ node: "chop", start: -500, end: -200 }], running: [] },
      { stations: stations() },
    );
    expect(times(late)).toEqual([
      ["chop", -500, -200],
      ["wash@sink", -200, -170],
      ["move@stove", -170, -140],
      ["fry", -140, 160],
    ]);
  });

  it("labels a wash in the text timeline", () => {
    const { l, exp } = chopThenFry("egg");
    const text = renderTimeline(schedule(exp, l, { stations: stations() }), exp, 18 * 60);
    expect(text).toContain("wash@sink (wash; inferred)");
  });

  it("washes after the carbonara's egg base", () => {
    const exp = expand(lib, "spaghetti-carbonara-bacon");
    const tl = schedule(exp, lib, { equipment: { kitchen, registry }, stations: stations() });
    const base = tl.tasks.find((t) => t.node === "whisk_base");
    expect(washes(tl).some((w) => base !== undefined && w.start >= base.end)).toBe(true);
  });

  it("never has the cook wash while doing other hands-on work, in any fixture", () => {
    let checked = 0;
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const tl = schedule(expand(lib, impl.id), lib, { stations: stations() });
      const loaded = tl.tasks.filter((t) => t.load > 0 && t.end > t.start);
      for (const w of washes(tl)) {
        expect(w.end - w.start, impl.id).toBe(30);
        for (const t of loaded)
          if (t !== w) expect(w.end <= t.start || t.end <= w.start, `${impl.id}: ${w.node} / ${t.node}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

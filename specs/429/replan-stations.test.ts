// Target: packages/engines/test/replan-stations.test.ts
// replan() keeps close steps close, and no move lands on an addition (#429).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { replan, schedule, validateTimeline } from "../src/schedule/index.ts";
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

function stations(): StationData {
  const doc = read(join(ref, "stations.json")) as {
    stations: { id: string; equipment: string[] }[];
    raw_products: string[];
  };
  return {
    stations: doc.stations,
    move: "~30 s",
    wash: "~30 s",
    rawProducts: doc.raw_products,
    tetheredTechniques: [],
  };
}

const equipment = {
  board: { type: "cutting-board" },
  skillet: { type: "skillet" },
  colander: { type: "colander" },
  pot: { type: "saucepan" },
};

const five = { attention: "active", duration: "5 min" };
const input = (id: string, product: string) => ({ id, kind: "input", product, qty: "1" });
const op = (id: string, from: readonly unknown[], uses: readonly string[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: "stir",
  in: from,
  uses,
  text: "Stir.",
  time: five,
  ...extra,
});

/** A recipe from these nodes, with one output for each named node. */
function recipe(nodes: readonly { readonly id: string }[], outputs: readonly string[]) {
  const bundle = Bundle.parse({
    format: "recipe-graph/1.0",
    implementations: [
      {
        id: "stations-walk",
        produces: outputs.map((port) => ({ port, product: "water" })),
        params: {},
        equipment,
        nodes,
        outputs: Object.fromEntries(outputs.map((port) => [port, { from: port }])),
      },
    ],
  });
  const l = buildLibrary([...bundles, bundle]);
  return { l, exp: expand(l, "stations-walk") };
}

const times = (tl: Timeline) => tl.tasks.map((t) => [t.node, t.start, t.end]);
const start = (tl: Timeline) => Math.min(...tl.tasks.map((t) => t.start));

/** Drain in the colander (sink), then at once toss in the skillet (stove). */
const drainThenToss = (product: string) =>
  recipe(
    [
      input("food", product),
      op("drain", ["food"], ["colander"], { storage: [{ max: "0 s" }] }),
      op("toss", ["drain"], ["skillet"]),
    ],
    ["toss"],
  );

describe("replan() with stations (#429)", () => {
  it.each(["water", "egg"])("keeps a no-wait pair back to back when nothing is late (%s)", (product) => {
    const { l, exp } = drainThenToss(product);
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const again = replan(exp, l, plan, { now: start(plan), done: [], running: [] }, opts);
    expect(times(again)).toEqual(times(plan));
    expect(again.issues).toEqual(plan.issues);
  });

  it("drops a move that would land on an addition to a step running alongside", () => {
    const { l, exp } = recipe(
      [
        input("onion", "water"),
        input("stock", "water"),
        input("salt", "water"),
        op("chop", ["onion"], ["board"]),
        op("fry", ["chop"], ["skillet"]),
        op("simmer", ["stock", { from: "salt", interject: { at: "870 s" } }], ["pot"], {
          time: { attention: "passive", duration: "20 min" },
        }),
      ],
      ["fry", "simmer"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    expect(plan.tasks.find((t) => t.node === "simmer")?.additions?.map((a) => a.at)).toEqual([-330]);
    expect(plan.tasks.filter((t) => t.node.startsWith("move@"))).toEqual([]);
    expect(plan.issues).toEqual([]);
    expect(validateTimeline(exp, l, plan, opts)).toEqual([]);
  });

  it("still walks between stations when a running step is late", () => {
    const { l, exp } = recipe(
      [input("onion", "water"), op("chop", ["onion"], ["board"]), op("fry", ["chop"], ["skillet"])],
      ["fry"],
    );
    const opts = { stations: stations() };
    const plan = schedule(exp, l, opts);
    const again = replan(exp, l, plan, { now: 0, done: [], running: [{ node: "chop", start: -630 }] }, opts);
    expect(times(again)).toEqual([
      ["chop", -630, 0],
      ["move@stove", 0, 30],
      ["fry", 30, 330],
    ]);
  });

  it("changes no fixture's plan when nothing is late", () => {
    const opts = { equipment: { kitchen, registry }, stations: stations() };
    let checked = 0;
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const exp = expand(lib, impl.id);
      const plan = schedule(exp, lib, opts);
      if (!plan.tasks.length) continue;
      const again = replan(exp, lib, plan, { now: start(plan), done: [], running: [] }, opts);
      expect(times(again), impl.id).toEqual(times(plan));
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });
});

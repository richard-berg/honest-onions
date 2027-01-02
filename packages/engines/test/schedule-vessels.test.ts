import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  type EquipmentType,
  EquipmentSnapshot,
  EquipmentTypes,
  Implementation,
  parseQuantity,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, canServe, expand, resolveEquipment } from "../src/core/index.ts";
import { schedule, validateTimeline } from "../src/schedule/index.ts";

const root = join(import.meta.dirname, "../../..");
const read = (p: string) => parseStrictJson(readFileSync(join(root, p), "utf8"));
const fixtures = "fixtures/recipes";
const bundles = readdirSync(join(root, fixtures))
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(`${fixtures}/${f}`)));
const lib = buildLibrary(bundles);
const types = EquipmentTypes.parse(read("packages/reference-data/equipment-types.json")).equipment_types;
const apartment = EquipmentSnapshot.parse(read("packages/reference-data/kitchens/typical-us-apartment.json"));

/** The sample kitchen with `pots` pots and `dutchOvens` Dutch ovens, under a registry. */
function kitchenWith(pots: number, dutchOvens = 0, from: readonly EquipmentType[] = types) {
  const registry = buildEquipmentRegistry(from);
  const rest = apartment.items.filter((i) => !canServe(registry, i.type, "pot"));
  const items = [
    ...rest,
    { type: equipmentId("pot"), count: pots },
    ...(dutchOvens ? [{ type: equipmentId("dutch-oven"), count: dutchOvens }] : []),
  ];
  return { registry, kitchen: resolveEquipment({ ...apartment, items }, registry) };
}

// The first pot's water waits for `finish` while the second boils in it: no order frees the pot.
const boil = (id: string, pot: string, from: readonly string[]) => ({
  id,
  kind: "op",
  technique: techniqueId("boil"),
  text: id,
  in: from,
  uses: [pot],
  time: { attention: "passive", duration: "10 min" },
});
const twoPots = Implementation.parse({
  id: "two-pots",
  produces: [{ port: "out", product: productId("water") }],
  params: {},
  equipment: { a: { type: equipmentId("pot") }, b: { type: equipmentId("pot") } },
  nodes: [boil("first", "a", []), boil("second", "b", ["first"]), boil("finish", "a", ["first", "second"])],
  outputs: { out: { from: "finish" } },
});
const boilLib = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [twoPots] }]);
const boiling = expand(boilLib, "two-pots");

// The granola heats three oils, each in a pot until it is fried in, in two recipe slots.
const granola = expand(lib, "savory-granola-alinea");
// Supply one measured batch of each dredged vegetable so both frying tasks occupy the pot.
for (const op of granola.nodes)
  if (["fry_onion", "fry_celery"].includes(op.path))
    op.inputs = op.inputs.map((edge) => (edge.timing ? { ...edge, qty: parseQuantity("50 g") } : edge));
const waits = (issues: readonly string[]) => issues.filter((i) => i.includes("its output waits"));

describe("vessel occupancy (#27)", () => {
  it("reports an output that keeps the only pot busy while another step needs it", () => {
    const tl = schedule(boiling, boilLib, { equipment: kitchenWith(1) });
    expect(waits(tl.issues)).toEqual([
      `first: its output waits 10 min in a ${equipmentId("pot")} that another step needs`,
    ]);
  });

  it.each([false, true])("keeps both vessels occupied when a slot spans two types (reassigned: %s)", (reassigned) => {
    const registry = buildEquipmentRegistry(types);
    const kitchen = resolveEquipment(
      EquipmentSnapshot.parse({
        format: "recipe-graph/2.0",
        id: "vessels",
        name: "Vessels",
        items: [
          { type: equipmentId("dutch-oven"), count: reassigned ? 2 : 1 },
          { type: equipmentId("stockpot") },
          { type: equipmentId("saucepan") },
        ],
      }),
      registry,
    );
    const impl = Implementation.parse({
      ...twoPots,
      equipment: {
        a: { type: equipmentId("pot"), count: "2" },
        b: { type: equipmentId("stockpot") },
        other: { choice: [{ type: equipmentId("dutch-oven") }, { type: equipmentId("saucepan") }], count: "2" },
      },
      nodes: [
        { ...boil("first", "a", []), uses: reassigned ? ["a", "other"] : ["a"] },
        boil("second", "b", ["first"]),
        boil("finish", "a", ["first", "second"]),
      ],
    });
    const source = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(source, impl.id);
    const opts = { equipment: { kitchen, registry } };
    const tl = schedule(exp, source, opts);
    const issue = `first: its output waits 10 min in a ${equipmentId("stockpot")} that another step needs`;
    expect(waits(tl.issues)).toEqual([issue]);
    expect(waits(validateTimeline(exp, source, tl, opts))).toEqual([issue]);
  });

  it("says nothing when the kitchen has a pot for each", () => {
    expect(waits(schedule(boiling, boilLib, { equipment: kitchenWith(2) }).issues)).toEqual([]);
  });

  it("only holds food in types marked as vessels", () => {
    const unmarked = types.map(({ vessel: _, ...t }) => t);
    expect(waits(schedule(boiling, boilLib, { equipment: kitchenWith(1, 0, unmarked) }).issues)).toEqual([]);
  });

  it("checks a given timeline the same way", () => {
    const equipment = kitchenWith(1);
    const tl = schedule(boiling, boilLib, { equipment });
    expect(waits(validateTimeline(boiling, boilLib, tl, { equipment }))).toEqual(waits(tl.issues));
  });
});

describe("keeping occupied vessels free (#347)", () => {
  it("moves the oils so that one pot is enough where their storage allows", () => {
    const equipment = kitchenWith(1);
    const tl = schedule(granola, lib, { equipment });
    expect(tl.issues.filter((i) => /its output waits|over-books/.test(i))).toEqual([]);
    expect(waits(validateTimeline(granola, lib, tl, { equipment }))).toEqual([]);
  });

  it("counts every type that can serve a slot: a Dutch oven stands in for a second pot", () => {
    const equipment = kitchenWith(1, 1);
    const tl = schedule(boiling, boilLib, { equipment });
    expect(tl.issues.filter((i) => /its output waits|over-books/.test(i))).toEqual([]);
    expect(tl.tasks.find((t) => t.node === "second")?.resources).toContain(equipmentId("dutch-oven"));
    expect(validateTimeline(boiling, boilLib, tl, { equipment })).toEqual(
      tl.issues.filter((i) => !i.startsWith("doesn't fit")),
    );
  });

  it("over-books nothing in any fixture with the sample kitchen", () => {
    const registry = buildEquipmentRegistry(types);
    const equipment = { registry, kitchen: resolveEquipment(apartment, registry) };
    const over = [...lib.implementations.values()]
      .filter((impl) => impl.maturity !== "L0")
      .flatMap((impl) => schedule(expand(lib, impl.id), lib, { equipment }).issues.map((i) => `${impl.id}: ${i}`))
      .filter((i) => i.includes("over-books"));
    expect(over).toEqual([]);
  });
});

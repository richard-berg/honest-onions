import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  type EquipmentType,
  EquipmentSnapshot,
  EquipmentTypes,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { schedule, validateTimeline } from "../src/schedule/index.ts";

const root = join(import.meta.dirname, "../../..");
const read = (p: string) => parseStrictJson(readFileSync(join(root, p), "utf8"));
const fixtures = "fixtures/recipes";
const lib = buildLibrary(
  readdirSync(join(root, fixtures))
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(read(`${fixtures}/${f}`))),
);
const types = EquipmentTypes.parse(read("packages/reference-data/equipment-types.json")).equipment_types;
const apartment = EquipmentSnapshot.parse(read("packages/reference-data/kitchens/typical-us-apartment.json"));

/** The sample kitchen with `pots` pots, under a registry. */
function kitchenWith(pots: number, from: readonly EquipmentType[] = types) {
  const registry = buildEquipmentRegistry(from);
  const items = apartment.items.map((i) => (i.type === "pot" ? { ...i, count: pots } : i));
  return { registry, kitchen: resolveEquipment({ ...apartment, items }, registry) };
}

// The granola heats three oils, each in a pot until it is fried in, in two recipe slots.
const granola = expand(lib, "savory-granola-alinea");
const waits = (issues: readonly string[]) => issues.filter((i) => i.includes("its output waits"));

describe("vessel occupancy (#27)", () => {
  it("reports each output that keeps the only pot busy while another step needs it", () => {
    const tl = schedule(granola, lib, { equipment: kitchenWith(1) });
    expect(waits(tl.issues).map((i) => i.slice(0, i.indexOf(":")))).toEqual([
      "heat_rice_oil",
      "heat_onion_oil",
      "heat_celery_oil",
    ]);
    expect(waits(tl.issues)[0]).toMatch(/^heat_rice_oil: its output waits .+ in a pot that another step needs$/);
  });

  it("says nothing when the kitchen has a pot for each", () => {
    expect(waits(schedule(granola, lib, { equipment: kitchenWith(3) }).issues)).toEqual([]);
  });

  it("only holds food in types marked as vessels", () => {
    const unmarked = types.map(({ vessel: _, ...t }) => t);
    expect(waits(schedule(granola, lib, { equipment: kitchenWith(1, unmarked) }).issues)).toEqual([]);
  });

  it("checks a given timeline the same way", () => {
    const equipment = kitchenWith(1);
    const tl = schedule(granola, lib, { equipment });
    expect(waits(validateTimeline(granola, lib, tl, { equipment }))).toEqual(waits(tl.issues));
  });
});

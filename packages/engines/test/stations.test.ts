// Target: packages/engines/test/stations.test.ts
// Stations (#394): the CC0 data, the loader argument, and `stationOf`.
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { schedule, stationOf } from "../src/schedule/index.ts";
import type { StationData } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const ref = join(import.meta.dirname, "../../reference-data");
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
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
const equipment = { kitchen, registry };

/** The file's data, in the shape `schedule()` takes. */
function load(): StationData {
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

describe("reference-data/stations.json (#394)", () => {
  it("lists the four stations and their equipment types", () => {
    expect(load().stations).toEqual([
      {
        id: "counter",
        name: "Counter",
        equipment: [equipmentId("bowl"), equipmentId("chef-knife"), equipmentId("cutting-board")].sort(),
      },
      { id: "oven", name: "Oven", equipment: [equipmentId("oven")] },
      { id: "sink", name: "Sink", equipment: [equipmentId("colander")] },
      {
        id: "stove",
        name: "Stove",
        equipment: [equipmentId("burner"), equipmentId("pot"), equipmentId("skillet")].sort(),
      },
    ]);
  });

  it("names only equipment types the registry knows, each at one station", () => {
    const seen = new Set<string>();
    for (const s of load().stations)
      for (const t of s.equipment) {
        expect(registry.byName.has(t), t).toBe(true);
        expect(seen.has(t), `${t} at two stations`).toBe(false);
        seen.add(t);
      }
  });

  it("holds the default move and wash times, the raw Products, and the tethered techniques", () => {
    const d = load();
    expect(d.move).toBe("~30 s");
    expect(d.wash).toBe("~30 s");
    expect([...d.rawProducts].sort()).toEqual(
      [
        productId("beef"),
        productId("egg"),
        productId("fish"),
        productId("pork"),
        productId("poultry"),
        productId("shellfish"),
      ].sort(),
    );
    expect([...d.tetheredTechniques].sort()).toEqual(
      [techniqueId("caramelize"), techniqueId("deep-fry"), techniqueId("temper")].sort(),
    );
  });

  it("carries the format and a provenance, like the other reference files", () => {
    const doc = read(join(ref, "stations.json")) as Record<string, unknown>;
    expect(doc["format"]).toBe("recipe-graph/2.0");
    expect(doc["provenance"]).toMatchObject({ status: "original" });
  });

  it("is exported by the package", () => {
    const pkg = JSON.parse(readFileSync(join(ref, "package.json"), "utf8")) as { exports: Record<string, string> };
    expect(pkg.exports["./stations.json"]).toBe("./stations.json");
  });
});

describe("stationOf (#394)", () => {
  it("is the station of the first used slot that has one", () => {
    const data = load();
    expect(stationOf([[equipmentId("skillet")]], data)).toBe("stove");
    expect(stationOf([[equipmentId("bowl")], [equipmentId("skillet")]], data)).toBe("counter");
    expect(stationOf([[equipmentId("whisk")], [equipmentId("oven")], [equipmentId("bowl")]], data)).toBe("oven");
  });

  it("reads a slot's alternatives in order and takes the first with a station", () => {
    const data = load();
    expect(stationOf([[equipmentId("whisk"), equipmentId("colander")]], data)).toBe("sink");
    expect(stationOf([[equipmentId("pot"), equipmentId("colander")]], data)).toBe("stove");
  });

  it("is undefined for an op with no slot, or none at a station", () => {
    const data = load();
    expect(stationOf([], data)).toBeUndefined();
    expect(stationOf([[equipmentId("whisk")], [equipmentId("aluminum-foil")]], data)).toBeUndefined();
  });
});

describe("schedule() with stations (#394)", () => {
  it("accepts the data and changes nothing, in every non-L0 fixture", () => {
    let checked = 0;
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const exp = expand(lib, impl.id);
      // Tethered techniques (#396), moves (#395), and washes (#422, wash.test.ts) do change timelines.
      const stations = { ...load(), tetheredTechniques: [], move: "0 s", wash: "0 s" };
      expect(schedule(exp, lib, { equipment, stations }), impl.id).toEqual(schedule(exp, lib, { equipment }));
      expect(schedule(exp, lib, { stations }), impl.id).toEqual(schedule(exp, lib));
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

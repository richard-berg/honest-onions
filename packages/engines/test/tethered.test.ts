// Target: packages/engines/test/tethered.test.ts
// Tethered steps: while one runs, the cook's other hands-on steps are at the same station.
import { equipmentId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { schedule, validateTimeline } from "../src/schedule/index.ts";
import type { StationData, Timeline } from "../src/schedule/index.ts";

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

/** The reference stations, with `extra` equipment types added at the stove and `without` ones removed. */
function stations(extra: readonly string[] = [], without: readonly string[] = []): StationData {
  const doc = read(join(ref, "stations.json")) as {
    stations: { id: string; equipment: string[] }[];
    move: string;
    wash: string;
    raw_products: string[];
    tethered_techniques: string[];
  };
  return {
    stations: doc.stations.map((s) => ({
      id: s.id,
      equipment: [...s.equipment, ...(s.id === "stove" ? extra.map(equipmentId) : [])].filter(
        (t) => !without.map(equipmentId).includes(t),
      ),
    })),
    move: doc.move,
    wash: doc.wash,
    rawProducts: doc.raw_products,
    tetheredTechniques: doc.tethered_techniques,
  };
}

const overlaps = (tl: Timeline, a: string, b: string) => {
  const x = tl.tasks.find((t) => t.node === a)!;
  const y = tl.tasks.find((t) => t.node === b)!;
  return x.start < y.end && y.start < x.end;
};
const tether = (issues: readonly string[]) => issues.filter((i) => i.includes("needs the cook while"));

// The shallots caramelize at the stove (`cooker`, `burner`) while the bouillon is strained (`fine-mesh-strainer`, no station).
const exp = expand(lib, "quail-jelly-fat-duck");
const STRAIN = "bouillon/strain";

describe("tethered steps (#396)", () => {
  it("strains during the caramelizing when no stations are given", () => {
    expect(overlaps(schedule(exp, lib, { equipment }), "caramelize", STRAIN)).toBe(true);
  });

  it("keeps a hands-on step at another station out of a tethered step", () => {
    const tl = schedule(exp, lib, { equipment, stations: stations() });
    expect(overlaps(tl, "caramelize", STRAIN)).toBe(false);
    expect(tether(tl.issues)).toEqual([]);
  });

  it("lets a hands-on step at the same station run during a tethered step", () => {
    const tl = schedule(exp, lib, { equipment, stations: stations(["fine-mesh-strainer"]) });
    expect(overlaps(tl, "caramelize", STRAIN)).toBe(true);
  });

  it("blocks every other hands-on step when the tethered step has no station", () => {
    const tl = schedule(exp, lib, { equipment, stations: stations(["fine-mesh-strainer"], ["burner"]) });
    expect(overlaps(tl, "caramelize", STRAIN)).toBe(false);
  });

  it("reports a timeline that takes the cook away from a tethered step", () => {
    const tl = schedule(exp, lib, { equipment });
    expect(tether(validateTimeline(exp, lib, tl, { equipment, stations: stations() }))).toContain(
      "bouillon/strain: needs the cook while caramelize keeps them at the stove",
    );
    expect(tether(validateTimeline(exp, lib, tl, { equipment, stations: stations([], ["burner"]) }))).toContain(
      "bouillon/strain: needs the cook while caramelize keeps them there",
    );
    expect(
      tether(validateTimeline(exp, lib, tl, { equipment, stations: stations(["fine-mesh-strainer"]) })),
    ).not.toContain("bouillon/strain: needs the cook while caramelize keeps them at the stove");
    expect(tether(validateTimeline(exp, lib, tl, { equipment }))).toEqual([]);
  });

  it("schedules every non-L0 fixture without breaking a tether", () => {
    let checked = 0;
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const e = expand(lib, impl.id);
      const tl = schedule(e, lib, { equipment, stations: stations() });
      expect(tether(tl.issues), impl.id).toEqual([]);
      expect(tether(validateTimeline(e, lib, tl, { equipment, stations: stations() })), impl.id).toEqual([]);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("changes nothing when no technique is tethered", () => {
    const none = { ...stations(), tetheredTechniques: [], move: "0 s", wash: "0 s" };
    expect(schedule(exp, lib, { equipment, stations: none })).toEqual(schedule(exp, lib, { equipment }));
  });
});

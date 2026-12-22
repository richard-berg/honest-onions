// Target: packages/engines/test/whole-ahead-cleaning.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { replan, schedule, validateTimeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(fixtures)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(read(join(fixtures, f)))),
);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);
const H = 3600;
const D = 24 * H;
const opts = {
  equipment: { kitchen, registry },
  available: [
    [-D - 4 * H, -D],
    [-75 * 60, 0],
  ] as [number, number][],
};

describe("a whole-ahead timeline in a kitchen that adds cleanings (#398)", () => {
  const exp = expand(lib, "beet-caviar-blini-chefsteps");
  const tl = schedule(exp, lib, opts);

  it("validateTimeline returns the timeline's own issues instead of throwing", () => {
    expect(validateTimeline(exp, lib, tl, opts)).toEqual(tl.issues.filter((i) => !i.startsWith("doesn't fit")));
  });

  it("replan does not throw", () => {
    const first = tl.tasks[0];
    expect(first).toBeDefined();
    expect(() => replan(exp, lib, tl, { now: first!.start, done: [], running: [] }, opts)).not.toThrow();
  });
});

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { schedule, validateTimeline } from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);
const equipment = { kitchen, registry };

const cleans = (tl: ReturnType<typeof schedule>) => tl.tasks.filter((t) => t.node.startsWith("clean@"));

describe("inferred cleaning steps (#348)", () => {
  it("washes the whisk between the buttermilk's whisking and the dry mix's (pancakes, one whisk)", () => {
    const exp = expand(lib, "pancakes-dairy-free");
    const tl = schedule(exp, lib, { equipment });
    const wash = cleans(tl);
    expect(wash.map((t) => t.node)).toEqual(["clean@whisk"]);
    const [w] = wash;
    expect(w).toMatchObject({ inferred: true, load: 100, resources: ["cook", "whisk"] });
    // The type's `clean` time, "~30 s".
    expect(w!.end - w!.start).toBe(30);
    // It sits between the two uses: the step before it ends by its start, and a step after it starts at or after its end.
    const whisks = tl.tasks.filter((t) => t.resources.includes("whisk") && t !== w);
    expect(whisks.some((t) => t.end <= w!.start)).toBe(true);
    expect(whisks.some((t) => t.start >= w!.end)).toBe(true);
    expect(tl.issues.filter((i) => /over-books|starts before/.test(i))).toEqual([]);
    expect(validateTimeline(exp, lib, tl, { equipment })).toEqual(
      tl.issues.filter((i) => !i.startsWith("doesn't fit")),
    );
  });

  it("adds none without a kitchen: nothing says how many items there are", () => {
    expect(cleans(schedule(expand(lib, "pancakes-dairy-free"), lib))).toEqual([]);
  });

  it("never lets the cook wash while doing other hands-on work, in any fixture", () => {
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const tl = schedule(expand(lib, impl.id), lib, { equipment });
      const busy = tl.tasks.filter((t) => t.load === 100 && t.end > t.start);
      for (const a of cleans(tl))
        for (const b of busy)
          if (a !== b) expect(a.end <= b.start || b.end <= a.start, `${impl.id}: ${a.node} / ${b.node}`).toBe(true);
    }
  });
});

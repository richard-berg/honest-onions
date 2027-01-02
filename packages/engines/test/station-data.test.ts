// Target: packages/engines/test/station-data.test.ts
// The reference station file, read into what `schedule()` takes.
import { equipmentId, productId, techniqueId } from "./references.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseStrictJson } from "@honestonions/recipe-schema";
import { stationDataOf } from "../src/schedule/index.ts";

const root = join(import.meta.dirname, "../../..");
const file = parseStrictJson(readFileSync(join(root, "packages/reference-data/stations.json"), "utf8"));

describe("stationDataOf (#430)", () => {
  it("reads the reference file's stations, times, raw Products, and tethered techniques", () => {
    const data = stationDataOf(file);
    expect(data.stations).toContainEqual({ id: "sink", equipment: [equipmentId("colander")] });
    expect(data.stations.map((s) => s.id)).toEqual(["counter", "oven", "sink", "stove"]);
    expect(data.move).toBe("~30 s");
    expect(data.wash).toBe("~30 s");
    expect(data.rawProducts).toContain(productId("egg"));
    expect(data.tetheredTechniques).toEqual([
      techniqueId("caramelize"),
      techniqueId("deep-fry"),
      techniqueId("temper"),
    ]);
  });

  it("throws on a document that isn't station data", () => {
    expect(() => stationDataOf({ stations: "none" })).toThrow(/^stations:/);
    expect(() => stationDataOf(null)).toThrow(/^stations:/);
  });
});

describe("hon schedule (#430)", () => {
  it("adds the moves between stations", () => {
    const out = execFileSync(
      process.execPath,
      [join(root, "packages/engines/src/cli.ts"), "schedule", "menu-fall-dinner"],
      {
        cwd: root,
        encoding: "utf8",
      },
    );
    expect(out).toContain("(move; inferred)");
  });
});

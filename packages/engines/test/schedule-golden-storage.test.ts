import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { type Window, schedule } from "../src/schedule/index.ts";

const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary([Bundle.parse(parseStrictJson(readFileSync(join(fixtures, "stock.json"), "utf8")))]);

const H = 3600;
const D = 24 * H;
/** Two windows: the last 3 hours, and 4 hours that end `ahead` seconds before serving. */
const windows = (ahead: number): Window[] => [
  [-ahead - 4 * H, -ahead],
  [-3 * H, 0],
];
const keeps = (issues: readonly string[]) => issues.filter((i) => /but keeps/.test(i));

describe("schedule: French onion soup made ahead (#374, #30)", () => {
  const exp = expand(lib, "french-onion-soup");
  const plan = (ahead: number) => schedule(exp, lib, { available: windows(ahead) });

  it.each([1, 2, 3])("the baked onions wait %i day(s) in the fridge, within its 3 days", (days) => {
    const tl = plan(days * D);
    expect(tl.tasks.find((t) => t.node === "bake_ajar")?.stored).toBe("fridge");
    expect(keeps(tl.issues)).toEqual([]);
  });

  it("5 days ahead is an issue: the fridge keeps it 3", () => {
    const tl = plan(5 * D);
    expect(keeps(tl.issues).some((i) => i.startsWith("bake_ajar: ") && /but keeps 72 h/.test(i))).toBe(true);
  });
});

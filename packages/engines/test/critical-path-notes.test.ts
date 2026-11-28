import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { criticalPath } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

/** The notes `criticalPath()` pushes for a fixture at its defaults. */
const notes = (id: string) => {
  const found: string[] = [];
  criticalPath(expand(lib, id), lib, found);
  return found;
};

describe("critical path notes", () => {
  it("say which control edges the path ignores, but not the untimed or intermittent summaries", () => {
    // The jollof has 9 untimed steps; `untimed` counts them, so no note repeats it.
    expect(notes("jollof-chicken-thighs")).toEqual([
      "salt_chicken: control edges aren't scheduled yet (#28)",
      "roast_chicken: control edges aren't scheduled yet (#28)",
    ]);
  });

  it("say when a duration falls back to one unit's time", () => {
    expect(notes("chili-con-carne-batched")).toEqual([
      "sear_beef: no input to measure against 3/4-7/8 [lb_av]; using one unit's time",
    ]);
  });

  it("are empty for a recipe the timeline has nothing to say about, and don't change the path", () => {
    expect(notes("whipped-cream-electric-mixer")).toEqual([]);
    const exp = expand(lib, "whipped-cream-electric-mixer");
    expect(criticalPath(exp, lib, [])).toEqual(criticalPath(exp, lib));
  });
});

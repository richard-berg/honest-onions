import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { type ExpandOptions, buildLibrary, expand } from "../src/core/index.ts";
import { schedule } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
const text = (f: string) => readFileSync(join(dir, f), "utf8");
const bundles = (edit: (s: string) => string = (s) => s) =>
  files.map((f) => Bundle.parse(parseStrictJson(edit(text(f)))));
const lib = buildLibrary(bundles());

/** How long a step takes on the timeline, in seconds, and what the timeline says about measuring it. */
function step(id: string, node: string, opts: ExpandOptions = {}, from = lib) {
  const t = schedule(expand(from, id, opts), from);
  const task = t.tasks.find((x) => x.node === node)!;
  return { seconds: task.end - task.start, notes: t.issues.filter((i) => i.startsWith(`${node}: no input`)) };
}

describe("batched durations", () => {
  it("count the chili's trimmed cubes through the salting step: the source's four batches", () => {
    expect(step("chili-con-carne-batched", "sear_beef")).toEqual({ seconds: 4 * 300, notes: [] });
  });

  it("add batches as the recipe scales up", () => {
    expect(step("chili-con-carne-batched", "sear_beef", { params: { servings: "12 {serving}" } }).seconds).toBe(
      8 * 300,
    );
  });

  it("add any overhead once per batch", () => {
    const withOverhead = buildLibrary(
      bundles((s) => s.replace('"batch": "~5 min" }', '"batch": "~5 min", "overhead": "1 min" }')),
    );
    expect(step("chili-con-carne-batched", "sear_beef", {}, withOverhead).seconds).toBe(4 * 360);
  });

  it("don't take the frying oil for the food fried in it", () => {
    for (const node of ["fry_onion", "fry_celery"])
      expect(step("savory-granola-alinea", node)).toEqual({
        seconds: 180,
        notes: [`${node}: no input to measure against ~50 g; using one unit's time`],
      });
  });
});

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { type ExpandOptions, buildLibrary, expand, timingIssues, graphIssues } from "../src/core/index.ts";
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
  return { seconds: task.end - task.start, notes: t.issues.filter((i) => i.startsWith(`${node}: timing input`)) };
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
      bundles((s) => s.replace(/"batch":\s*"~5 min"/, '"batch":"~5 min","overhead":"1 min"')),
    );
    expect(step("chili-con-carne-batched", "sear_beef", {}, withOverhead).seconds).toBe(4 * 360);
  });
});

describe("measured duration inputs", () => {
  const tortillas = "tortillas-buttermilk-bacon-fat";
  const chili = "chili-con-carne-batched";
  const granola = "savory-granola-alinea";
  const cream = "whipped-cream-by-hand";
  const examples = bundles();
  const ops = (id: string) =>
    examples
      .flatMap((b) => b.implementations)
      .find((i) => i.id === id)!
      .nodes.filter((n) => n.kind === "op");
  for (const id of [tortillas, chili, granola, cream]) for (const op of ops(id)) op.in?.reverse();
  const explicit = buildLibrary(examples.map((b) => Bundle.parse(b)));
  it("requires exactly one marker on all six measured operations", () => {
    for (const id of [tortillas, chili, granola, cream]) {
      expect(timingIssues(explicit.implementations.get(id)!)).toEqual([]);
      const unmarked = structuredClone(lib.implementations.get(id)!);
      for (const node of unmarked.nodes)
        if (node.kind === "op") for (const edge of node.in ?? []) if (typeof edge !== "string") delete edge.timing;
      expect(timingIssues(unmarked)).toHaveLength(id === tortillas || id === granola ? 2 : 1);
      expect(graphIssues(explicit.implementations.get(id)!)).toEqual([]);
    }
  });
  it("uses the measured outputs through rolling and salting with reordered draws", () => {
    expect(step(tortillas, "roll", {}, explicit).seconds).toBe(8 * 150);
    expect(step(tortillas, "cook", {}, explicit).seconds).toBe(7 * 150 + 120); // The last tortilla finishes two minutes after rolling ends.
    expect(step(chili, "sear_beef", {}, explicit).seconds).toBe(4 * 300);
    expect(step(chili, "sear_beef", { params: { servings: "12 {serving}" } }, explicit).seconds).toBe(8 * 300);
  });
  it("reports unmeasured dredged food without estimating from oil", () => {
    const t = schedule(expand(explicit, granola), explicit);
    for (const food of ["celery", "onion"])
      expect(t.issues).toContain("fry_" + food + ": timing input has no usable measure against ~50 g");
  });
  it.each([
    ["soft", 180],
    ["stiff", 300],
  ] as const)("whisks only cream for %s peaks", (peak, seconds) => {
    expect(step(cream, "whisk", { params: { peak } }, explicit).seconds).toBe(seconds);
  });
  it("distinguishes repeated draws and rejects two marked occurrences", () => {
    const impl = structuredClone(explicit.implementations.get(chili)!);
    const op = impl.nodes.find((n) => n.id === "sear_beef")!;
    if (op.kind !== "op") throw new Error("missing sear");
    op.in = [
      { from: "salt_beef.salted", qty: "1 [lb_av]" },
      { from: "salt_beef.salted", qty: "2 [lb_av]", timing: true },
    ];
    const from = { ...explicit, implementations: new Map(explicit.implementations).set(chili, impl) };
    expect(step(chili, "sear_beef", {}, from).seconds).toBe(3 * 300);
    op.in.push({ from: "salt_beef.salted", timing: true });
    expect(graphIssues(impl)).toContain(chili + "/sear_beef: mark exactly one timing input");
  });
});

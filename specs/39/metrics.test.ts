// Target: packages/engines/test/metrics.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, add, mul, parseStrictJson, rat } from "@honestonions/recipe-schema";
import { buildLibrary, expand, nearestOps, sourcesOf } from "../src/core/index.ts";
import { renderMetrics, structureMetrics } from "../src/lint/index.ts";
import { criticalPath } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

/** Expands one small inline recipe against the fixture library. */
function expandInline(nodes: unknown[]) {
  const impl = Implementation.parse({
    id: "t",
    produces: [{ port: "out", product: "p" }],
    params: {},
    nodes,
    outputs: { out: { from: "last" } },
  });
  return expand(buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [impl] }]), "t");
}
const op = (id: string, inputs: unknown[], minutes?: number) => ({
  id,
  kind: "op",
  technique: "x",
  text: id,
  in: inputs,
  ...(minutes !== undefined ? { time: { attention: "active", duration: `${minutes} min` } } : {}),
});
const salt = { id: "salt", kind: "input", product: "salt-kosher", qty: "1 [tsp_us]" };
const egg = { id: "egg", kind: "input", product: "egg", qty: "2" };

describe("structure metrics (Peterson 2025)", () => {
  it("counts one branch for a linear recipe, and one per chain where parallel work starts", () => {
    const linear = expandInline([salt, op("a", ["salt"]), op("b", ["a"]), op("last", ["b"])]);
    expect(structureMetrics(linear)).toMatchObject({ actions: 3, branches: 1 });
    const two = expandInline([salt, egg, op("a", ["salt"]), op("b", ["egg"]), op("last", ["a", "b"])]);
    expect(structureMetrics(two)).toMatchObject({ actions: 3, branches: 2 });
  });

  it("counts leaf ingredients, but not utility inputs or optional ones left out", () => {
    const water = { id: "water", kind: "input", product: "water", utility: true };
    const garnish = { id: "garnish", kind: "input", product: "chives", optional: true };
    const exp = expandInline([salt, egg, water, garnish, op("last", ["salt", "egg", "water", "garnish"])]);
    expect(structureMetrics(exp)).toMatchObject({ actions: 1, branches: 1, ingredients: 2 });
  });

  it("gives golden values for whipped cream, the pecan pie, the fall menu, and the carbonara", () => {
    const of = (id: string) => structureMetrics(expand(lib, id));
    expect(of("whipped-cream-electric-mixer")).toEqual({
      actions: 3,
      branches: 1,
      ingredients: 1,
      complexity: rat(17, 10),
    });
    expect(of("apple-pie-pecan-bourbon-caramel")).toEqual({
      actions: 31,
      branches: 6,
      ingredients: 27,
      complexity: rat(179, 10),
    });
    expect(of("menu-fall-dinner")).toEqual({ actions: 87, branches: 18, ingredients: 64, complexity: rat(981, 20) });
    expect(of("spaghetti-carbonara-bacon")).toEqual({
      actions: 11,
      branches: 2,
      ingredients: 8,
      complexity: rat(121, 20),
    });
  });

  it("scores 0.5·branches + 0.35·actions + 0.15·ingredients exactly, in whole hundredths, on every structured fixture", () => {
    for (const impl of [...lib.implementations.values()].filter((i) => i.maturity !== "L0")) {
      const m = structureMetrics(expand(lib, impl.id));
      const score = add(
        add(mul(rat(1, 2), rat(m.branches)), mul(rat(7, 20), rat(m.actions))),
        mul(rat(3, 20), rat(m.ingredients)),
      );
      expect(m.complexity, impl.id).toEqual(score);
      expect(mul(m.complexity, rat(100)).d, impl.id).toBe(1n);
    }
  });
});

describe("critical path", () => {
  it("follows the longest chain of typical durations, ignoring the cook: two 10-minute steps at once, then 5", () => {
    const exp = expandInline([salt, egg, op("a", ["salt"], 10), op("b", ["egg"], 10), op("last", ["a", "b"], 5)]);
    expect(criticalPath(exp, lib)).toEqual({ seconds: 900, steps: 2, untimed: 0 });
  });

  it("counts a step with no duration as no time, and reports how many there are", () => {
    const exp = expandInline([salt, op("a", ["salt"], 10), op("b", ["a"]), op("last", ["b"], 5)]);
    expect(criticalPath(exp, lib)).toEqual({ seconds: 900, steps: 3, untimed: 1 });
  });

  it("gives golden values for whipped cream, the pecan pie, the fall menu, and the carbonara", () => {
    const of = (id: string) => criticalPath(expand(lib, id), lib);
    expect(of("whipped-cream-electric-mixer")).toEqual({ seconds: 114, steps: 3, untimed: 0 });
    expect(of("apple-pie-pecan-bourbon-caramel")).toEqual({ seconds: 20898, steps: 18, untimed: 0 });
    expect(of("menu-fall-dinner")).toEqual({ seconds: 21138, steps: 19, untimed: 0 });
    expect(of("spaghetti-carbonara-bacon")).toEqual({ seconds: 1485, steps: 7, untimed: 0 });
  });
});

describe("nearest ops", () => {
  it("are the node's own path for an op, none for an input, and the batch's op for a shared-batch portion", () => {
    const exp = expand(lib, "menu-fall-dinner");
    const near = nearestOps(exp);
    expect(near("biscuits/trim")).toEqual(["biscuits/trim"]);
    expect(near("soup/oil")).toEqual([]);
    expect(near("soup/stock")).toEqual(["batch:stock-chicken-brown-pressure-cooked/strain"]);
    const portion = exp.nodes.find((x) => x.path === "soup/stock")!;
    expect(sourcesOf(portion)).toEqual(["batch:stock-chicken-brown-pressure-cooked/strain"]);
  });

  it("list a step's data-edge sources, then its after steps", () => {
    const exp = expandInline([
      salt,
      op("a", ["salt"], 1),
      { id: "b", kind: "op", technique: "x", text: "b", in: ["a"] },
      { id: "last", kind: "op", technique: "x", text: "last", in: ["b"], after: ["a"] },
    ]);
    const last = exp.nodes.find((x) => x.path === "last")!;
    expect(sourcesOf(last)).toEqual(["b", "a"]);
  });
});

describe("pnpm hon metrics output", () => {
  it("prints each recipe's critical path, counts, and score, in the order given", () => {
    const text = renderMetrics([
      {
        impl: "whipped",
        structure: { actions: 3, branches: 1, ingredients: 1, complexity: rat(17, 10) },
        critical: { seconds: 114, steps: 3, untimed: 0 },
      },
      {
        impl: "pie",
        structure: { actions: 1, branches: 1, ingredients: 0, complexity: rat(17, 20) },
        critical: { seconds: 20898, steps: 1, untimed: 2 },
      },
    ]);
    expect(text).toBe(
      [
        "whipped",
        "  critical path: about 1⅞ min typical, 3 steps",
        "  actions 3, branches 1, ingredients 1",
        "  complexity 1.70 (Peterson 2025: 0.5 × branches + 0.35 × actions + 0.15 × ingredients)",
        "",
        "pie",
        "  critical path: about 5¾ hr typical, 1 step (2 without a time)",
        "  actions 1, branches 1, ingredients 0",
        "  complexity 0.85 (Peterson 2025: 0.5 × branches + 0.35 × actions + 0.15 × ingredients)",
      ].join("\n"),
    );
  });

  it("shows minutes under an hour and hours from an hour on, and a zero score as 0.00", () => {
    const line = (seconds: number) =>
      renderMetrics([
        {
          impl: "x",
          structure: { actions: 0, branches: 0, ingredients: 0, complexity: rat(0) },
          critical: { seconds, steps: 0, untimed: 0 },
        },
      ]).split("\n");
    expect(line(0)[1]).toBe("  critical path: 0 min typical, 0 steps");
    expect(line(3599)[1]).toBe("  critical path: about 60 min typical, 0 steps");
    expect(line(3600)[1]).toBe("  critical path: 1 hr typical, 0 steps");
    expect(line(5400)[3]).toBe(
      "  complexity 0.00 (Peterson 2025: 0.5 × branches + 0.35 × actions + 0.15 × ingredients)",
    );
  });
});

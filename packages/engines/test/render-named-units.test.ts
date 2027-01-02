// Target: packages/engines/test/render-named-units.test.ts
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, type Implementation, parseStrictJson, pluralizeNamed } from "@honestonions/recipe-schema";
import { type ExpandOptions, buildLibrary, expand } from "../src/core/index.ts";
import { renderExpansion } from "../src/render/index.ts";

// #136: an amount in a named unit and the Product's name (or, on a ← line, the node id) never say one noun twice.

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

/** The expansion's text, one trimmed line each. */
const lines = (l: typeof lib, id: string, opts: ExpandOptions = {}) =>
  renderExpansion(expand(l, id, opts), l)
    .split("\n")
    .map((s) => s.trim());
/** The step line that starts with `n.`, and the ← line under it. */
const step = (text: readonly string[], n: number) => {
  const i = text.findIndex((s) => s.startsWith(`${n}. `));
  return [text[i], text[i + 1]];
};

describe("carbonara step 9 (golden)", () => {
  it("says each egg once at 2 servings", () => {
    expect(step(lines(lib, "spaghetti-carbonara-bacon", { params: { servings: "2 {serving}" } }), 9)).toEqual([
      "9. Measure the bacon fat into the medium bowl and whisk in 1¼ oz Pecorino Romano, 2 eggs, 1 egg yolk, and ½ tsp black pepper until combined. [1–2 min; active]",
      "← strain_bacon.fat (½ tbsp), 1¼ oz pecorino, 2 eggs, 1 egg yolk, ½ tsp pepper",
    ]);
  });

  it("says each egg once at the default scale", () => {
    expect(step(lines(lib, "spaghetti-carbonara-bacon"), 9)).toEqual([
      "9. Measure the bacon fat into the medium bowl and whisk in 2½ oz Pecorino Romano, 3 eggs, 1 egg yolk, and 1 tsp black pepper until combined. [1–2 min; active]",
      "← strain_bacon.fat (1 tbsp), 2½ oz pecorino, 3 eggs, 1 egg yolk, 1 tsp pepper",
    ]);
  });

  it("writes the number and the name as written when the name starts with the unit, even above one (operator's rule)", () => {
    expect(step(lines(lib, "spaghetti-carbonara-bacon", { params: { servings: "8 {serving}" } }), 9)).toEqual([
      "9. Measure the bacon fat into the medium bowl and whisk in 5 oz Pecorino Romano, 6 eggs, 2 egg yolk, and 2 tsp black pepper until combined. [1–2 min; active]",
      "← strain_bacon.fat (2 tbsp), 5 oz pecorino, 6 eggs, 2 eggs yolk, 2 tsp pepper",
    ]);
  });
});

describe("a name that starts with the unit's word", () => {
  it("drops the unit for sheet gelatin, singular and plural", () => {
    expect(step(lines(lib, "guava-sponge-alinea"), 2)).toEqual([
      "2. Soak 5 sheet gelatin in ice water for 5 minutes, until pliable. [5 min; passive]",
      "← 5 sheets gelatin, ice_water",
    ]);
    expect(lines(lib, "smores-wd50")).toContain(
      "27. [Ganache squares (wd~50)] Bloom 1 sheet gelatin in cold water. [about 5 min; passive]",
    );
  });
});

describe("a ← line whose node id ends with the unit's word", () => {
  it("drops the unit and keeps the id", () => {
    expect(step(lines(lib, "risotto-butternut-pressure-cooker"), 12)).toEqual([
      "12. Toss the chunks with 2 tbsp of the extra-virgin olive oil, the crushed garlic, the peeled, cored apple, 1 pinch red pepper flakes, 2 sprigs fresh sage, and a large pinch of kosher salt; spread evenly on one sheet. [2–3 min; active]",
      "← cut.chunks, 6 tbsp oil (2 tbsp), crush_garlic, core_apple, 1 pinch pepper_flakes, 2 sage_sprigs, salt",
    ]);
  });
});

describe("names that don't repeat the unit render as they do today", () => {
  it("keeps the unit for garlic, bacon, butter, salt, tomatoes, chives, and charcoal", () => {
    const has = (id: string, ...want: string[]) => {
      const text = lines(lib, id).join("\n");
      for (const w of want) expect(text, `${id}: ${w}`).toContain(w);
    };
    has("spaghetti-carbonara-bacon", "3 cloves garlic", "← 3 cloves garlic", "8 slices bacon", "← 8 slices bacon");
    has("pie-dough-easy", "2½ sticks unsalted butter", "← 2½ sticks butter");
    has("rhubarb-fool", "1 pinch table salt");
    has(
      "jollof-chicken-thighs",
      "½ can canned peeled tomatoes",
      "← ½ can tomatoes",
      "1 pat unsalted butter",
      "1 pat butter",
    );
    has("thai-flank-steak-herb-salad", "1 bunch fresh chives", "1 chimney charcoal");
  });

  it("leaves measured draws and the rest alone", () => {
    const text = lines(lib, "menu-fall-dinner").join("\n");
    expect(text).toContain("6 servings of the apple pie");
    expect(lines(lib, "lemon-chiffon-pie").join("\n")).toContain("the rest of the egg");
  });
});

describe("synthetic names", () => {
  const product = (id: string, name: string) => ({ id: productId(id), slug: id, name });
  const recipe = (id: string, food: string, qty: string): Implementation => ({
    id,
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    nodes: [
      { id: "food", kind: "input", product: productId(food), qty },
      { id: "prep", kind: "op", technique: techniqueId("x"), text: "Chop {food}.", in: ["food"] },
    ],
    outputs: { out: { from: "prep" } },
  });
  const l = buildLibrary([
    ...bundles,
    {
      format: "recipe-graph/2.0",
      products: [product("t-garlic-clove", "garlic clove"), product("t-egg-white", "egg white")],
      implementations: [
        recipe("t-ends", "t-garlic-clove", "3 {clove}"),
        recipe("t-ends-one", "t-garlic-clove", "1 {clove}"),
        recipe("t-range", "egg", "3-4 {egg}"),
        recipe("t-about", "t-egg-white", "~1/2 {egg}"),
        recipe("t-bare", "egg", "3"),
      ],
    },
  ]);
  const first = (id: string) => step(lines(l, id), 1)[0];

  it("drops the unit when the name ends with its word", () => {
    expect(first("t-ends")).toBe("1. Chop 3 garlic clove.");
    expect(first("t-ends-one")).toBe("1. Chop 1 garlic clove.");
  });

  it("says a range or an approximate amount once", () => {
    expect(first("t-range")).toBe("1. Chop 3–4 eggs.");
    expect(first("t-about")).toBe("1. Chop about ½ egg white.");
  });

  it("leaves a bare count alone", () => {
    expect(first("t-bare")).toBe("1. Chop 3 egg.");
  });
});

describe("every fixture", () => {
  it("never puts a unit word beside the same noun, at the default scale", () => {
    const same = (a: string, b: string) => a === b || pluralizeNamed(a) === b || a === pluralizeNamed(b);
    let checked = 0;
    const found: string[] = [];
    for (const id of [...lib.implementations.keys()].sort()) {
      let text: string[];
      try {
        text = lines(lib, id);
      } catch {
        continue;
      }
      for (const s of text) {
        if (!/^\d+\. |^← /.test(s)) continue;
        checked++;
        // "a" is too short to be a unit word ("as a" would match).
        const words = s.split(/[\s,()]+/);
        for (let i = 1; i < words.length; i++) {
          const a = words[i - 1] ?? "";
          const b = words[i] ?? "";
          if (/^[a-z]{3,}$/.test(a) && same(a, b)) found.push(`${id}: ${a} ${b}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(found).toEqual([]);
  });
});

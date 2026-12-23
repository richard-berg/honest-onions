import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, displayQuantity, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { renderTrim } from "../src/render/index.ts";
import { type TrimSuggestion, trimBatches } from "../src/scale/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const serves = (n: number) => ({ params: { servings: `${n} {serving}` } });
const row = (s: TrimSuggestion) => {
  const size = (b: TrimSuggestion["before"]) =>
    `${displayQuantity(b.made)}${b.left ? ` (${displayQuantity(b.left)} left)` : ""}`;
  return `${s.at}: ${size(s.before)} -> ${size(s.after)}`;
};
const rows = (id: string, n: number) => trimBatches(lib, id, serves(n)).suggestions.map(row);

describe("trimBatches: plated.json (#129)", () => {
  it("the guava bowl at 4: each sub-recipe at what four bowls draw", () => {
    expect(rows("guava-alinea", 4)).toMatchInlineSnapshot(`
      [
        "plaque: 48 squares (44 squares left) -> 4 squares",
        "ice: 500 g (480 g left) -> 20 g",
        "ice/syrup: 85 g -> about 3⅜ g",
        "powder: 400 g (360 g left) -> 40 g",
        "spheres: 48 spheres (44 spheres left) -> 4 spheres",
        "cereal: 330 g (298 g left) -> 32 g",
        "sponge: 40 sponges (36 sponges left) -> 4 sponges",
        "brie: 100 pieces (96 pieces left) -> 4 pieces",
        "brie/tuile: 335 g -> about 13⅜ g",
        "soda: 2855 g (about 155⅔ tbsp left) -> 325 g",
      ]
    `);
  });

  it("the guava bowl at 33", () => {
    expect(rows("guava-alinea", 33)).toMatchInlineSnapshot(`
      [
        "plaque: 48 squares (15 squares left) -> 33 squares",
        "ice: 500 g (335 g left) -> 165 g",
        "ice/syrup: 85 g -> about 28 g",
        "powder: 400 g (70 g left) -> 330 g",
        "spheres: 48 spheres (15 spheres left) -> 33 spheres",
        "cereal: 330 g (66 g left) -> 264 g",
        "sponge: 40 sponges (7 sponges left) -> 33 sponges",
        "brie: 100 pieces (67 pieces left) -> 33 pieces",
        "brie/tuile: 335 g -> about 110½ g",
        "soda: 2855 g (about 10⅔ tbsp left) -> 2681¼ g",
      ]
    `);
  });

  it("the jelly of quail at 4: the terrine stays whole, and its fat is named", () => {
    expect(rows("jelly-of-quail-fat-duck", 4)).toMatchInlineSnapshot(`
      [
        "mousse: 611 g (571 g left) -> 40 g",
        "jelly: 1250 g (1170 g left) -> 80 g",
        "jelly/bouillon: 750 g -> 48 g",
        "cream: 850 g (810 g left) -> 40 g",
        "parfait: 1 terrine (about 982 g left) -> 1 terrine (about 982 g left)",
        "butter: 167 g (147 g left) -> 20 g",
        "tuile: 280 tuiles (276 tuiles left) -> 4 tuiles",
        "film: 500 rectangles (496 rectangles left) -> 4 rectangles",
      ]
    `);
    const parfait = trimBatches(lib, "jelly-of-quail-fat-duck", serves(4)).suggestions.find((s) => s.at === "parfait");
    expect(parfait).toMatchObject({ limit: "step", alsoDraws: ["fat"] });
  });

  it("the jelly of quail at 33", () => {
    expect(rows("jelly-of-quail-fat-duck", 33)).toMatchInlineSnapshot(`
      [
        "mousse: 611 g (281 g left) -> 330 g",
        "jelly: 1250 g (590 g left) -> 660 g",
        "jelly/bouillon: 750 g -> 396 g",
        "cream: 850 g (520 g left) -> 330 g",
        "parfait: 1 terrine (about 779 g left) -> 1 terrine (about 779 g left)",
        "butter: 167 g (2 g left) -> 165 g",
        "tuile: 280 tuiles (247 tuiles left) -> 33 tuiles",
        "film: 500 rectangles (467 rectangles left) -> 33 rectangles",
      ]
    `);
  });

  it("only suggests: the recipe expands as written afterwards", () => {
    const written = expand(lib, "guava-alinea", serves(4));
    trimBatches(lib, "guava-alinea", serves(4));
    expect(expand(lib, "guava-alinea", serves(4))).toEqual(written);
  });

  it("a child's applies.min is the smallest batch suggested", () => {
    const soda = lib.implementations.get("guava-soda-alinea")!;
    const limited = {
      ...lib,
      implementations: new Map(lib.implementations).set(soda.id, { ...soda, applies: { soda: { min: "1000 g" } } }),
    };
    const result = trimBatches(limited, "guava-alinea", serves(4));
    const found = result.suggestions.find((s) => s.at === "soda")!;
    expect(displayQuantity(found.after.made)).toBe("1000 g");
    expect(found.after.left).toBeDefined();
    expect(found.limit).toBe("min");
    expect(result.issues).toEqual([]);
    expect(renderTrim(result, limited)).toContain("its smallest batch");
  });

  it("a shared batch is made at the summed demand, and a drawn byproduct is named", () => {
    const found = trimBatches(lib, "menu-chefsteps-tasting").suggestions;
    const demi = found.find((s) => s.at === "batch:demi-glace-beef")!;
    expect([demi.before, demi.after].map((b) => displayQuantity(b.made))).toEqual(["450 g", "425 g"]);
    expect(demi.after.left).toBeUndefined();
    expect(found.find((s) => s.at === "duck/duck")?.alsoDraws).toEqual(["crumble"]);
  });

  it("shows a batch count only as a kitchen fraction", () => {
    expect(renderTrim(trimBatches(lib, "jelly-of-quail-fat-duck", serves(4)), lib)).toMatchInlineSnapshot(`
      "suggested batch sizes (nothing changes until you confirm):
        mousse (pea mousse): make 40 g instead of 611 g (571 g left over)
        jelly (quail jelly): make 80 g instead of 1250 g (1170 g left over)
        jelly/bouillon (white chicken stock): make 48 g instead of 750 g
        cream (langoustine cream): make 40 g instead of 850 g (810 g left over)
        parfait (foie gras parfait): keep 1 terrine (about 982 g left over); made in whole batches
        butter (truffle and oak butter): make 20 g instead of 167 g (147 g left over)
        tuile (fig tuile): make 4 tuiles instead of 280 tuiles (276 tuiles left over)
        film (oak film): make 4 rectangles instead of 500 rectangles (496 rectangles left over)"
    `);
  });

  it("says so when there is nothing to resize", () => {
    expect(renderTrim({ suggestions: [], issues: [] }, lib)).toBe("no sub-recipe batch to resize");
  });
});

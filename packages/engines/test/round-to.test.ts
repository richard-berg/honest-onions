// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bundle, displayQuantity, parseQuantity, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, displayAmount, expand, roundToCount } from "../src/core/index.ts";
import { renderExpansion } from "../src/render/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const dir = new URL("../../../fixtures/recipes/", import.meta.url);
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(new URL(f, dir), "utf8")))),
);
const carbonara = (servings: string) =>
  expand(lib, "spaghetti-carbonara-bacon", { params: { servings: `${servings} {serving}` } });
const amounts = (servings: string) =>
  carbonara(servings)
    .nodes.filter((n) => n.path === "eggs" || n.path === "yolk")
    .map((n) => [n.path, displayQuantity(n.qty!), n.exact && displayQuantity(n.exact)]);
const line = (impl: string, product: string, servings: string) =>
  shoppingList(expand(lib, impl, { params: { servings } }), lib).lines.find((l) => l.product === product);

describe("whole counts (#41)", () => {
  it("rounds carbonara's eggs and yolk at half scale, ties up, and keeps the exact amounts", () => {
    expect(amounts("2")).toEqual([
      ["eggs", "2 eggs", "1½ eggs"],
      ["yolk", "1 egg", "½ egg"],
    ]);
  });

  it("never rounds below one", () => {
    expect(amounts("1")).toEqual([
      ["eggs", "1 egg", "¾ egg"],
      ["yolk", "1 egg", "¼ egg"],
    ]);
  });

  it("leaves whole amounts and other units alone", () => {
    expect(amounts("12").map((a) => a[2])).toEqual([undefined, undefined]);
    const grams = parseQuantity("7/2 g");
    expect(roundToCount(lib, "egg", grams)).toBe(grams);
  });

  it("warns once when rounding changes a ratio group, and reports the difference", () => {
    const exp = carbonara("2");
    expect(exp.warnings).toEqual(["emulsion: ratio group eggs : yolk was 3:1, now 2:1 (rounded to whole counts)"]);
    expect(renderExpansion(exp, lib)).toContain("eggs: 1½ eggs scaled, use 2 eggs (½ egg more)");
    expect(carbonara("8").warnings).toEqual([]);
  });

  it("totals the rounded amounts in the shopping list", () => {
    expect(line("spaghetti-carbonara-bacon", "egg", "2 {serving}")?.totals).toEqual(["2 eggs"]);
  });
});

describe("pinches (#41)", () => {
  const shown = (q: string, product = "salt-table") => displayAmount(lib, product, parseQuantity(q));

  it.each([
    ["1/2 {pinch}", "1 pinch"],
    ["2 {pinch}", "2 pinches"],
    ["3 {pinch}", "3 pinches"],
    ["4 {pinch}", "about ¼ tsp"],
    ["8 {pinch}", "about ½ tsp"],
  ])("shows %s as %s", (q, text) => {
    expect(shown(q)).toBe(text);
  });

  it("leaves a Product with no pinch fact as written", () => {
    expect(shown("8 {pinch}", "black-pepper")).toBe("8 pinches");
  });
});

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

const totals = (root: string, product: string) =>
  shoppingList(expand(lib, root), lib).lines.find((line) => line.product === product)?.totals;

describe("purchase units for cream, milk, and stock (#42)", () => {
  it("buys the fall dinner's cream by the cup", () => {
    expect(totals("menu-fall-dinner", "heavy-cream")).toEqual(["3 cups (need about 2⅝)"]);
  });

  it("buys milk by the quart, and cream given by weight by the cup", () => {
    expect(totals("poutine-modern", "milk-whole")).toEqual(["1 qt (need about ⅓)"]);
    expect(totals("celery-root-puree-alinea", "heavy-cream")).toEqual(["3 cups (need about 2⅛)"]);
  });

  it("buys stock by the carton, including a low-sodium subtype", () => {
    expect(totals("jollof-chicken-thighs", "stock-chicken")).toEqual(["1 carton (need about ½)"]);
    expect(totals("soup-roasted-broccoli-buttermilk", "stock-chicken-low-sodium")).toEqual([
      "2 cartons (need about 1½)",
    ]);
  });
});

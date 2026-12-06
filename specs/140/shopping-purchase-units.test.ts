// Target: packages/engines/test/shopping-purchase-units.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { type Library, buildLibrary, expand } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

/** The fixtures, with unsalted butter also sold by a `{block}` that no fact converts. */
const withBlock = buildLibrary(
  bundles.map((b) => ({
    ...b,
    ...(b.products
      ? {
          products: b.products.map((p) =>
            p.id === "butter-unsalted" ? { ...p, purchase_units: [...(p.purchase_units ?? []), "{block}"] } : p,
          ),
        }
      : {}),
  })),
);

const totals = (l: Library, root: string, product: string) =>
  shoppingList(expand(l, root), l).lines.find((line) => line.product === product)?.totals;

describe("purchase units on the shopping list (#140)", () => {
  it("buys the jollof's pat of butter as one stick, not a pound", () => {
    expect(totals(lib, "jollof-chicken-thighs", "butter-unsalted")).toEqual(["1 stick (need about ⅛)"]);
  });

  it("picks no purchase unit when the need can't reach one of them, and shows the amount as written", () => {
    expect(totals(withBlock, "jollof-chicken-thighs", "butter-unsalted")).toEqual(["1 pat"]);
  });

  it("keeps the totals of recipes whose butter already converted", () => {
    expect(totals(lib, "menu-fall-dinner", "butter-unsalted")).toEqual(["6 sticks (need about 5½)"]);
    expect(totals(lib, "jelly-of-quail-fat-duck", "butter-unsalted")).toEqual(["1 lb (need about ⅞)"]);
    expect(totals(lib, "pie-shell-blind-baked", "butter-unsalted")).toEqual(["1 stick"]);
    expect(totals(lib, "guava-alinea", "butter-unsalted")).toEqual(["1 stick (need about ⅛)"]);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { schedule } from "../src/schedule/index.ts";

const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const load = (...files: string[]) =>
  buildLibrary(files.map((f) => Bundle.parse(parseStrictJson(readFileSync(join(fixtures, f), "utf8")))));
const H = 3600;
const D = 24 * H;
const keeps = (issues: readonly string[]) => issues.filter((i) => /but keeps/.test(i));

describe("schedule: a sub-recipe too long for the last window is made whole early and stored (#388)", () => {
  it("risotto: the vegetable stock is made whole a day ahead and kept in the fridge", () => {
    const lib = load("stock.json");
    const exp = expand(lib, "risotto-butternut-pressure-cooker", { choose: { stock: "homemade" } });
    const tl = schedule(exp, lib, {
      available: [
        [-D - 4 * H, -D],
        [-75 * 60, 0],
      ],
    });
    expect(keeps(tl.issues)).toEqual([]);
    expect(tl.tasks.find((t) => t.node === "stock/strain")?.stored).toBe("fridge");
    for (const step of ["combine", "boil", "simmer", "lift", "strain"])
      expect(tl.tasks.find((t) => t.node === `stock/${step}`)?.start).toBeLessThan(-D);
  });

  it("poutine: the demi-glace's reduce and season stay together, with the demi-glace stored", () => {
    const lib = load("complex.json", "stock.json");
    const tl = schedule(expand(lib, "poutine-modern"), lib, {
      available: [
        [-D - 4 * H, -D],
        [-H, 0],
      ],
    });
    expect(keeps(tl.issues)).toEqual([]);
    expect(tl.tasks.find((t) => t.node === "demi/season")?.stored).toBe("fridge");
  });

  it.each([1, 2])("pie shell, %i day(s) ahead: the dough is made whole and kept wrapped in the fridge", (days) => {
    const lib = load("pie-dough.json");
    const tl = schedule(expand(lib, "pie-shell-blind-baked"), lib, {
      available: [
        [-days * D - 15 * 60, -days * D],
        [-(4 * H + 15 * 60), 0],
      ],
    });
    expect(keeps(tl.issues)).toEqual([]);
    expect(tl.tasks.find((t) => t.node === "dough/divide")?.stored).toBe("fridge, wrapped");
  });

  it.each([1, 7])("menu, %i day(s) ahead: the brown stock is stored in the fridge, not split", (days) => {
    const names = [
      "stock.json",
      ...[
        "baking",
        "buttermilk",
        "complex",
        "jollof",
        "marinade",
        "menu",
        "pasta",
        "pie-dough",
        "plated",
        "raw",
        "staples",
        "whipped-cream",
      ].map((n) => `${n}.json`),
    ];
    const lib = load(...names);
    const tl = schedule(expand(lib, "menu-fall-dinner"), lib, {
      available: [
        [-days * D - 4 * H, -days * D],
        [-3 * H, 0],
      ],
    });
    expect(tl.tasks.find((t) => t.node === "batch:stock-chicken-brown-pressure-cooked/strain")?.stored).toBe("fridge");
    expect(tl.issues.filter((i) => /^batch:stock-chicken-brown-pressure-cooked\/.*but keeps/.test(i))).toEqual([]);
  });
});

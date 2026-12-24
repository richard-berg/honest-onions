import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { combineCooks } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

it("combineCooks shares stock between dishes within each Cook and keeps the two batches separate", () => {
  const menu = expand(lib, "menu-fall-dinner");
  expect(menu.issues).toEqual([]);
  const before = structuredClone(menu);
  const { expansion } = combineCooks([
    { name: "mon", expansion: menu },
    { name: "tue", expansion: menu },
  ]);
  expect(menu).toStrictEqual(before);

  const stock = "stock-chicken-brown-pressure-cooked";
  const batches = expansion.batches.filter((b) => b.impl === stock);
  expect(batches).toHaveLength(2);
  for (const name of ["mon", "tue"]) {
    const batch = `${name}/batch:${stock}`;
    const portions = [
      { path: `${name}/soup/stock`, option: "chicken-homemade" },
      { path: `${name}/main/stock`, option: "homemade" },
    ];
    expect(batches.find((b) => b.path === batch)?.members.map((m) => m.path)).toEqual(portions.map((p) => p.path));
    expect(expansion.decisions.find((d) => d.path === batch)).toMatchObject({ option: "together" });
    expect(expansion.selections.find((s) => s.at === batch)).toMatchObject({ impl: stock });
    expect(expansion.nodes.find((n) => n.path === `${batch}/strain`)).toMatchObject({ impl: stock });

    for (const { path, option } of portions) {
      expect(expansion.nodes.find((n) => n.path === path)).toMatchObject({
        batch,
        inputs: [{ from: `${batch}/strain.stock` }],
      });
      expect(expansion.selections.find((s) => s.at === path)).toMatchObject({ impl: stock, batch });
      expect(expansion.decisions.find((d) => d.path === path)).toMatchObject({ option, by: "parent" });
    }
  }
});

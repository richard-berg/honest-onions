import { productId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  FORMAT,
  Implementation,
  displayQuantity,
  parseQuantity,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));

function withStock(stock: string, portions = ["demi"]) {
  const parent = Implementation.parse({
    id: "demi-on-fries",
    produces: portions.map((port) => ({ port, product: productId("demi-glace-beef") })),
    params: { demi: { kind: "scale", default: "225 g" } },
    nodes: portions.map((id) => ({
      id,
      kind: "use",
      product: productId("demi-glace-beef"),
      qty: "$demi",
      measured: "after",
      select: { implementation: "demi-glace-beef" },
      choose: { stock, glucose: "include" },
    })),
    outputs: Object.fromEntries(portions.map((from) => [from, { from }])),
  });
  return buildLibrary([...bundles, { format: FORMAT, implementations: [parent] }]);
}

describe("choices fixed by a parent recipe", () => {
  const lib = withStock("bought");

  it("keeps the parent's bought stock on the shopping list when the cook picks an unknown option", () => {
    expect(lib.issues).toEqual([]);
    const exp = expand(lib, "demi-on-fries", { choose: { "demi/stock": "carton" } });
    const stock = shoppingList(exp).lines.find((l) => l.product === productId("stock-beef"));
    expect.soft(stock?.parts).toEqual([{ path: "demi/stock", qty: displayQuantity(parseQuantity("13/10 L")) }]);
    expect.soft(exp.decisions.find((d) => d.path === "demi/stock")).toMatchObject({ option: "bought", by: "parent" });
    expect(exp.issues).toEqual(["demi/stock: the parent recipe fixed bought; the cook's carton is ignored"]);
  });

  it("keeps an optional ingredient the parent included when the cook picks an unknown option", () => {
    const exp = expand(lib, "demi-on-fries", { choose: { "demi/glucose": "sometimes" } });
    expect(exp.decisions.find((d) => d.path === "demi/glucose")).toMatchObject({ option: "include", by: "parent" });
    expect(shoppingList(exp).lines.find((l) => l.product === productId("glucose-syrup"))?.totals).toEqual(["10 g"]);
    expect(exp.issues).toEqual(["demi/glucose: the parent recipe fixed include; the cook's sometimes is ignored"]);
  });

  it.each(["carton", "bought"])("reports the cook's %s pick once when both dishes share homemade stock", (pick) => {
    const exp = expand(lib, "menu-fall-dinner", { choose: { "main/stock": pick } });
    const stock = exp.batches.find((b) => b.impl === "stock-chicken-brown-pressure-cooked");
    expect.soft(stock?.members.map((m) => m.path)).toEqual(["soup/stock", "main/stock"]);
    expect.soft(exp.decisions.find((d) => d.path === "main/stock")).toMatchObject({ option: "homemade", by: "parent" });
    expect(exp.issues).toEqual([`main/stock: the parent recipe fixed homemade; the cook's ${pick} is ignored`]);
  });

  it("keeps conflicts at their original paths inside a shared batch", () => {
    const pair = withStock("bought", ["first", "second"]);
    expect(pair.issues).toEqual([]);
    const exp = expand(pair, "demi-on-fries", { choose: { "first/stock": "homemade", "second/glucose": "omit" } });
    expect(exp.batches.find((b) => b.impl === "demi-glace-beef")?.members.map((m) => m.path)).toEqual([
      "first",
      "second",
    ]);
    expect(exp.issues).toEqual([
      "first/stock: the parent recipe fixed bought; the cook's homemade is ignored",
      "second/glucose: the parent recipe fixed include; the cook's omit is ignored",
    ]);
  });

  it("rejects an unknown parent option even when the cook picks an offered one", () => {
    const exp = expand(withStock("carton"), "demi-on-fries", { choose: { "demi/stock": "bought" } });
    expect(exp.issues).toEqual(["demi/stock: unknown option carton"]);
    expect(exp.decisions.find((d) => d.path === "demi/stock")).toBeUndefined();
    expect(exp.selections.find((s) => s.at === "demi/stock")).toBeUndefined();
  });

  it("rejects the cook's unknown option when the parent has not fixed the choice", () => {
    const exp = expand(lib, "demi-glace-beef", { choose: { stock: "carton" } });
    expect(exp.issues).toEqual(["stock: unknown option carton"]);
    expect(exp.decisions.find((d) => d.path === "stock")).toBeUndefined();
    expect(exp.selections.find((s) => s.at === "stock")).toBeUndefined();
  });
});

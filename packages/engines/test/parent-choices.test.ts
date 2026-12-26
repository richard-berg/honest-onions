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

function withStock(stock: string) {
  const parent = Implementation.parse({
    id: "demi-on-fries",
    produces: [{ port: "out", product: "demi-glace-beef" }],
    params: { demi: { kind: "scale", default: "225 g" } },
    nodes: [
      {
        id: "demi",
        kind: "use",
        product: "demi-glace-beef",
        qty: "$demi",
        measured: "after",
        select: { implementation: "demi-glace-beef" },
        choose: { stock, glucose: "include" },
      },
    ],
    outputs: { out: { from: "demi" } },
  });
  return buildLibrary([...bundles, { format: FORMAT, implementations: [parent] }]);
}

describe("choices fixed by a parent recipe", () => {
  const lib = withStock("bought");

  it("keeps the parent's bought stock on the shopping list when the cook picks an unknown option", () => {
    expect(lib.issues).toEqual([]);
    const exp = expand(lib, "demi-on-fries", { choose: { "demi/stock": "carton" } });
    expect
      .soft(shoppingList(exp).lines.find((l) => l.product === "stock-beef")?.parts)
      .toEqual([{ path: "demi/stock", qty: displayQuantity(parseQuantity("13/10 L")) }]);
    expect.soft(exp.decisions.find((d) => d.path === "demi/stock")).toMatchObject({ option: "bought", by: "parent" });
    expect(exp.issues).toEqual(["demi/stock: the parent recipe fixed bought; the cook's carton is ignored"]);
  });

  it("keeps an optional ingredient the parent included when the cook picks an unknown option", () => {
    const exp = expand(lib, "demi-on-fries", { choose: { "demi/glucose": "sometimes" } });
    expect(exp.decisions.find((d) => d.path === "demi/glucose")).toMatchObject({ option: "include", by: "parent" });
    expect(shoppingList(exp).lines.find((l) => l.product === "glucose-syrup")?.totals).toEqual(["10 g"]);
    expect(exp.issues).toEqual(["demi/glucose: the parent recipe fixed include; the cook's sometimes is ignored"]);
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

import { describe, expect, it } from "vitest";
import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

function totals(amounts: string[], purchaseUnits: string[] = []) {
  const inputs = amounts.map((qty, i) => ({ id: `part${i}`, kind: "input", product: "garlic", qty }));
  const crush = { id: "crush", kind: "op", technique: "crush", text: "Crush.", in: inputs.map((n) => n.id) };
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: "garlic", name: "Garlic", purchase_units: purchaseUnits },
      { id: "paste", name: "Garlic paste" },
    ],
    implementations: [
      {
        id: "garlic-paste",
        produces: [{ port: "out", product: "paste" }],
        params: {},
        nodes: [...inputs, crush],
        outputs: { out: { from: "crush" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);
  const exp = expand(lib, "garlic-paste");
  expect(lib.issues).toEqual([]);
  expect(exp.issues).toEqual([]);
  return shoppingList(exp, lib).lines[0]?.totals;
}

describe("shopping ranges starting at zero", () => {
  it("shows the need in kilograms", () => {
    expect(totals(["0-2 kg"])).toEqual(["2 kg (need 0–2)"]);
  });

  it("keeps and pluralizes a named unit", () => {
    expect(totals(["0-3 {clove}"])).toEqual(["3 cloves (need 0–3)"]);
  });

  it("combines ranges in the first unit before rounding up", () => {
    expect(totals(["0-3/4 kg", "0-500 g"])).toEqual(["2 kg (need 0–1¼)"]);
  });

  it("still picks the first largest positive lower bound", () => {
    expect(totals(["0-2 kg", "100 g", "1/10 kg"])).toEqual(["2200 g (need 200–2200)"]);
  });

  it("still buys in the Product's purchase unit", () => {
    expect(totals(["0-1500 g"], ["kg"])).toEqual(["2 kg (need 0–1½)"]);
  });
});

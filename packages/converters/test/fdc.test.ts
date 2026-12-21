import { describe, expect, test } from "vitest";
import { fdcPortionFacts, fdcPropose, readSrLegacy, type FdcFood } from "../src/index.ts";

const food = (...portions: [amount: number, modifier: string, grams: number][]): FdcFood => ({
  fdcId: 1,
  description: "Test food",
  portions: portions.map(([amount, modifier, gramWeight], i) => ({ id: i + 1, amount, modifier, gramWeight })),
});

const pairs = (facts: readonly { qty: string; equals: string }[]) => facts.map((f) => `${f.qty} = ${f.equals}`);

describe("fdcPortionFacts", () => {
  test("reads volume and counted portions as exact quantities", () => {
    const { facts } = fdcPortionFacts(food([1, "cup", 227], [1, 'pat (1" sq, 1/3" high)', 5], [0.5, "tsp", 2.3]));
    expect(pairs(facts.map((f) => f.fact))).toEqual(["1 [cup_us] = 227 g", "1 {pat} = 5 g", "1/2 [tsp_us] = 23/10 g"]);
  });

  test("names a size after the mapping's noun, and skips it without one", () => {
    const onion = food([1, 'medium (2-1/2" dia)', 110]);
    expect(pairs(fdcPortionFacts(onion, { noun: "onion" }).facts.map((f) => f.fact))).toEqual([
      "1 {medium-onion} = 110 g",
    ]);
    expect(fdcPortionFacts(onion).skipped).toEqual(['1 medium (2-1/2" dia) = 110 g']);
  });

  test("skips servings and weights", () => {
    expect(fdcPortionFacts(food([1, "NLEA serving", 148], [1, "oz", 28.35])).facts).toEqual([]);
  });

  test("cites the food and the portion", () => {
    expect(fdcPortionFacts(food([1, "cup", 125])).facts[0]?.fact.provenance).toEqual({
      spans: ["fdc 1 portion 1"],
      note: "USDA FDC 1 (SR Legacy), Test food: 1 cup = 125 g",
    });
  });
});

describe("fdcPropose", () => {
  test("states one density, from the largest plain measure", () => {
    const cream = food([1, "cup, whipped", 120], [1, "tbsp", 15], [1, "cup, fluid (yields 2 cups whipped)", 238]);
    const out = fdcPropose(cream);
    expect(pairs(out.facts)).toEqual(["1 [cup_us] = 238 g"]);
    expect(out.alternatives.map((a) => a.descriptor)).toEqual(["whipped"]);
  });

  test("proposes no density for a food measured only one way or another, until told which", () => {
    const broccoli = food([1, "cup chopped", 91], [0.5, "cup, sliced", 40]);
    expect(fdcPropose(broccoli).facts).toEqual([]);
    expect(pairs(fdcPropose(broccoli, { density: "chopped" }).facts)).toEqual(["1 [cup_us] = 91 g"]);
  });
});

describe("readSrLegacy", () => {
  test("keeps well-formed foods and portions", () => {
    const json = {
      SRLegacyFoods: [
        {
          fdcId: 5,
          description: "Salt",
          foodPortions: [{ id: 1, amount: 1, modifier: "tsp", gramWeight: 6 }, { id: 2 }],
        },
        { description: "no id" },
      ],
    };
    expect(readSrLegacy(json)).toEqual([
      { fdcId: 5, description: "Salt", portions: [{ id: 1, amount: 1, modifier: "tsp", gramWeight: 6 }] },
    ]);
  });

  test("refuses another download", () => {
    expect(() => readSrLegacy({ FoundationFoods: [] })).toThrow("not an SR Legacy download");
  });
});

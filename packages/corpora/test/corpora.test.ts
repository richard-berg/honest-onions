import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { corpusStats, indexKey, parseYamakata, parseYamakataIndex } from "../src/index.ts";

// Invented text in the corpus's format: none of the corpus itself is committed.
const list = [
  "2 1 1 Bake VV0 Ac-B",
  "2 1 6 20 MC D-B",
  "2 1 9 minutes NN2 D-I",
  "1 1 1 Heat VV0 Ac-B",
  "1 1 6 oven NN1 T-B",
  "1 1 9 180 MC St-B",
  "1 1 13 C ZZ1 St-I",
  "",
].join("\r\n");
const flow = ["# a note", "1 1 6 t 1 1 1", "1 1 6 t-eq 2 1 1"].join("\n");

describe("the yamakata loader", () => {
  const recipe = parseYamakata({ corpus: "c", id: "Plain_cake_recipe__All_recipes_UK", entry: undefined }, list, flow);

  it("rebuilds each step's text in step order", () => {
    expect(recipe.title).toBe("Plain cake");
    expect(recipe.steps).toEqual([
      { number: 1, text: "Heat oven 180 C" },
      { number: 2, text: "Bake 20 minutes" },
    ]);
  });

  it("reads the flow edges and skips comments", () => {
    expect(recipe.edges).toEqual([
      { from: "1-1-6", label: "t", to: "1-1-1" },
      { from: "1-1-6", label: "t-eq", to: "2-1-1" },
    ]);
  });

  it("refuses a malformed edge", () => {
    expect(() => parseYamakata({ corpus: "c", id: "x", entry: undefined }, list, "1 1 t 1 1 1")).toThrow(/bad node id/);
  });

  it("maps file stems to entries from either index shape", () => {
    const index = parseYamakataIndex(
      JSON.stringify([
        { title: "a_-_b", url: "https://example.com/1" },
        { title: "c", file: "recipe-1.flow", url: "https://example.com/2" },
      ]),
    );
    expect(index.get(indexKey("a__b"))?.url).toBe("https://example.com/1");
    expect(index.get(indexKey("recipe-1"))?.url).toBe("https://example.com/2");
  });

  it("counts recipes that state times and temperatures", () => {
    const plain = { ...recipe, steps: [{ number: 1, text: "Stir well" }], ingredients: ["flour"] };
    expect(corpusStats([recipe, plain])).toEqual([
      { corpus: "c", recipes: 2, ingredientLines: 1, steps: 3, recipesWithTimes: 1, recipesWithTemperatures: 1 },
    ]);
  });
});

describe("corpus data", () => {
  it("is never committed", () => {
    const cwd = fileURLToPath(new URL("../../..", import.meta.url));
    expect(execFileSync("git", ["ls-files", "research/data"], { cwd, encoding: "utf8" })).toBe("");
  });
});

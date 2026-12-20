import { describe, expect, it } from "vitest";
import { flowGraph, parseYamakata } from "../src/index.ts";

// Invented text in the corpus's format: none of the corpus itself is committed.
// Step 1: "Preheat oven to 180 C ." Step 2: "Mix brown sugar and flour ." Step 3: "Bake the dough until firm ."
const list = [
  "1 1 1 Preheat VV0 Ac-B",
  "1 1 9 oven NN1 T-B",
  "1 1 14 to II O",
  "1 1 17 180 MC Ac2-B",
  "1 1 21 C ZZ1 Ac2-I",
  "2 1 1 Mix VV0 Ac-B",
  "2 1 5 brown JJ F-B",
  "2 1 11 sugar NN1 F-I",
  "2 1 21 flour NN1 F-B",
  "3 1 1 Bake VV0 Ac-B",
  "3 1 6 the AT O",
  "3 1 10 dough NN1 F-B",
  "3 1 22 firm NN1 extra Sf-B",
].join("\n");
const flow = [
  "1 1 9 t 1 1 1",
  "1 1 17 a 1 1 1",
  "2 1 5 t 2 1 1",
  "2 1 21 t 2 1 1",
  "2 1 1 f-eq 3 1 10",
  "3 1 10 t 3 1 1",
  "3 1 22 v-tm 3 1 1",
  "1 1 1 v-tm 3 1 1",
].join("\n");
const recipe = parseYamakata({ corpus: "c", id: "x", entry: undefined }, list, flow);

describe("the r-FG importer", () => {
  it("joins each mention's words", () => {
    expect(recipe.entities.map((e) => `${e.tag} ${e.text}`)).toEqual([
      "Ac Preheat",
      "T oven",
      "Ac2 180 C",
      "Ac Mix",
      "F brown sugar",
      "F flour",
      "Ac Bake",
      "F dough",
      "Sf firm",
    ]);
  });

  it("maps the labels to data and after edges, keeping coreference apart", () => {
    const graph = flowGraph(recipe);
    expect(graph.ops.map((n) => n.text)).toEqual(["Preheat", "Mix", "Bake"]);
    expect(graph.ingredients.map((n) => n.text)).toEqual(["brown sugar", "flour"]);
    expect(graph.edges).toEqual([
      { from: "2-1-5", to: "2-1-1", label: "data" },
      { from: "2-1-21", to: "2-1-1", label: "data" },
      { from: "2-1-1", to: "3-1-1", label: "data", via: "eq" },
      { from: "1-1-1", to: "3-1-1", label: "after" },
    ]);
  });

  it("joins repeated actions, follows a tool back to its contents, and survives a coreference cycle", () => {
    const words = ["Fry Ac", "stir Ac", "pan T", "Serve Ac", "rice F", "it F"].map(
      (word, i) => `1 1 ${String(i)} ${word.split(" ")[0] ?? ""} X ${word.split(" ")[1] ?? ""}-B`,
    );
    const edges = ["0 a-eq 1", "1 t-eq 2", "2 t 3", "4 f-eq 5", "5 f-eq 4", "5 t 3"].map((edge) => {
      const [from, label, to] = edge.split(" ");
      return `1 1 ${from ?? ""} ${label ?? ""} 1 1 ${to ?? ""}`;
    });
    const graph = flowGraph(
      parseYamakata({ corpus: "c", id: "y", entry: undefined }, words.join("\n"), edges.join("\n")),
    );
    expect(graph.ops.map((n) => n.text)).toEqual(["Fry", "Serve"]);
    // The cycle ends at whichever mention it re-enters.
    expect(graph.edges).toEqual([
      { from: "1-1-0", to: "1-1-3", label: "data", via: "eq" },
      { from: "1-1-4", to: "1-1-3", label: "data", via: "eq" },
    ]);
  });
});

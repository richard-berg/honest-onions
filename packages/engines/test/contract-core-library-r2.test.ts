import { Bundle, FORMAT, type StorageEntry } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary } from "../src/core/index.ts";

function outputIssues(entry: StorageEntry) {
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { id: "peas", name: "Peas" },
      { id: "puree", name: "Pea puree", storage: [{ max: "30 min" }, { condition: "fridge", max: "2 d" }] },
    ],
    implementations: [
      {
        id: "make-puree",
        produces: [{ port: "out", product: "puree" }],
        params: {},
        nodes: [
          { id: "peas", kind: "input", product: "peas", qty: "200 g" },
          { id: "blend", kind: "op", technique: "blend", in: ["peas"], text: "Blend the peas." },
        ],
        outputs: { out: { from: "blend", storage: [entry] } },
      },
    ],
  });
  return buildLibrary([bundle]).issues;
}

describe("output storage limits for the same condition", () => {
  it.each(["1 d", "2 d"])("accepts %s in the fridge despite a shorter as-made limit", (max) => {
    expect(outputIssues({ condition: "fridge", max })).toEqual([]);
  });

  it("reports only the fridge limit when the output keeps too long in the fridge", () => {
    expect(outputIssues({ condition: "fridge", max: "3 d" })).toEqual([
      "make-puree output out: storage 3 d loosens puree's 2 d",
    ]);
  });

  it("checks an output with no condition against only the as-made limit", () => {
    expect(outputIssues({ max: "3 d" })).toEqual(["make-puree output out: storage 3 d loosens puree's 30 min"]);
  });
});

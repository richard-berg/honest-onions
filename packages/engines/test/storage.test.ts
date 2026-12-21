import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, StorageConditions, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, madeStorage, parseCondition, storageOf, withDefaultSteps } from "../src/core/index.ts";
import { renderImplementation } from "../src/render/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(join(import.meta.dirname, path), "utf8"));
const conditions = StorageConditions.parse(read("../../reference-data/storage-conditions.json")).storage_conditions;
const lib = buildLibrary(
  ["stock", "whipped-cream"].map((f) => Bundle.parse(read(`../../../fixtures/recipes/${f}.json`))),
);

describe("storage conditions", () => {
  it("reads the place and the opened qualifier", () => {
    expect(parseCondition(undefined)).toEqual({ place: "as-made", opened: false });
    expect(parseCondition("fridge, wrapped")).toEqual({ place: "fridge", opened: false });
    expect(parseCondition("fridge, opened")).toEqual({ place: "fridge", opened: true });
  });

  it("inherits the steps an entry doesn't write", () => {
    const full = withDefaultSteps({ condition: "freezer", max: "3 mo" }, conditions);
    expect([full.enter?.technique, full.exit?.technique]).toEqual(["freeze", "thaw"]);
    expect(withDefaultSteps({ condition: "refrigerator" }, conditions).enter?.technique).toBe("refrigerate");
  });

  it("keeps the steps an entry writes", () => {
    const enter = { technique: "cool", text: "Cool in an ice bath." };
    expect(withDefaultSteps({ condition: "fridge, sealed", enter }, conditions).enter).toEqual(enter);
  });

  it("gives nothing to food as made or to an unlisted place", () => {
    expect(withDefaultSteps({ max: "0 s" }, conditions)).toEqual({ max: "0 s" });
    expect(withDefaultSteps({ condition: "warm water bath" }, conditions)).toEqual({ condition: "warm water bath" });
  });

  it("leaves an opened package's shelf life off made food", () => {
    const bought = storageOf(lib, "stock-chicken");
    expect(bought?.map((s) => s.condition)).toEqual(["fridge, opened"]);
    expect(madeStorage(bought)).toBeUndefined();
    expect(madeStorage([{ condition: "fridge" }, { condition: "fridge, opened" }])).toEqual([{ condition: "fridge" }]);
    expect(lib.issues).toEqual([]);
  });

  it("marks inherited steps on a card", () => {
    const stock = lib.implementations.get("stock-chicken-brown-pressure-cooked");
    if (!stock) throw new Error("fixture missing");
    const card = renderImplementation(stock, lib, conditions);
    expect(card).toContain("fridge [in: refrigerate (default), out: unwrap (default)]");
    expect(card).toContain("freezer [in: freeze (default), out: thaw]");
  });
});

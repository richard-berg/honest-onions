import { ALLERGENS, type Bundle, FORMAT } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";

import { buildLibrary } from "../src/core/index.ts";

const bundle = (allergens: string[]): Bundle => ({
  format: FORMAT,
  products: [{ id: "pecorino", name: "pecorino", allergens }],
  implementations: [],
});

describe("allergen vocabulary (#118)", () => {
  it("accepts every listed id", () => {
    expect(buildLibrary([bundle([...ALLERGENS])]).issues).toEqual([]);
  });

  it("reports an id outside the list", () => {
    expect(buildLibrary([bundle(["milk", "dairy"])]).issues).toEqual(["product pecorino: unknown allergen milk"]);
  });
});

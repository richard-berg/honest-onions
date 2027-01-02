import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, LineageRecord, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, extractSubRecipe, inlineWithLineage } from "../src/core/index.ts";

// #327: the refactors say what they moved, as `Version.lineage` records it.

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const withRecipes = (...implementations: Implementation[]) =>
  buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations }]);

describe("refactor lineage", () => {
  const original = buildLibrary(bundles).implementations.get("beets-pickled-quick")!;
  const { parent, child, lineage } = extractSubRecipe(
    original,
    ["brine"],
    productId("pickling-brine"),
    "pickling-brine",
  );
  const moved = child.nodes.map((n) => n.id);

  it("records what an extract moved, and which use replaced it", () => {
    expect(lineage).toEqual([{ kind: "extract", from: moved, to: ["brine"], child: "pickling-brine" }]);
  });

  it("records what an inline brought back, with no `renamed` when every id could stay", () => {
    const back = inlineWithLineage(parent, "brine", withRecipes(child));
    expect(back.lineage).toEqual([{ kind: "inline", from: ["brine"], to: moved, child: "pickling-brine" }]);
    for (const record of [...lineage, ...back.lineage]) expect(LineageRecord.parse(record)).toEqual(record);
  });

  it("names the ids an inline had to change", () => {
    const salt = (id: string) => ({ id, kind: "input", product: productId("salt"), qty: "1 g" });
    const sauce = Implementation.parse({
      id: "sauce",
      produces: [{ port: "out", product: productId("sauce") }],
      params: { batch: { kind: "scale", default: "1 {recipe}" } },
      nodes: [salt("salt"), { id: "stir", kind: "op", technique: techniqueId("stir"), text: "stir", in: ["salt"] }],
      outputs: { out: { from: "stir" } },
    });
    const dish = Implementation.parse({
      id: "dish",
      produces: [{ port: "out", product: productId("dish") }],
      params: {},
      nodes: [
        salt("salt"),
        {
          id: "s",
          kind: "use",
          product: productId("sauce"),
          qty: "1 {recipe}",
          measured: "after",
          select: { implementation: "sauce" },
        },
        { id: "fry", kind: "op", technique: techniqueId("fry"), text: "fry", in: ["salt", "s"] },
      ],
      outputs: { out: { from: "fry" } },
    });
    const { lineage: records } = inlineWithLineage(dish, "s", withRecipes(sauce, dish));
    expect(records).toEqual([
      { kind: "inline", from: ["s"], to: ["s_salt", "stir"], child: "sauce", renamed: { salt: "s_salt" } },
    ]);
  });
});

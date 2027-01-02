// Target: packages/engines/test/refactor.test.ts
import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import {
  type Library,
  buildLibrary,
  expand,
  extractSubRecipe,
  graphIssues,
  inlineSubRecipe,
} from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

// #168: a branch of a recipe graph becomes a sub-recipe (a use), and back.

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);
const get = (id: string) => lib.implementations.get(id)!;
/** The fixtures plus some more recipes. */
const withRecipes = (...more: Implementation[]): Library =>
  buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: more }]);
const ids = (i: Implementation) => i.nodes.map((n) => n.id).sort();
const node = (i: Implementation, id: string) => i.nodes.find((n) => n.id === id);
/** A recipe with its nodes in id order, so two can be compared. */
const sorted = (i: Implementation) => ({
  ...i,
  nodes: [...i.nodes].sort((a, b) => (a.id < b.id ? -1 : 1)),
});
const totals = (l: Library, id: string) =>
  shoppingList(expand(l, id), l).lines.map((x) => ({ product: x.product, totals: x.totals }));

describe("extracting a sub-recipe", () => {
  const original = get("beets-pickled-quick");
  const { parent, child } = extractSubRecipe(original, ["brine"], productId("pickling-brine"), "pickling-brine");

  it("moves the chosen step and everything only it draws into the new recipe", () => {
    expect(child.id).toBe("pickling-brine");
    expect(ids(child)).toEqual(["brine", "salt", "sugar", "vinegar", "water"]);
    expect(child.produces).toEqual([{ port: "out", product: productId("pickling-brine") }]);
    expect(child.params).toEqual({ batch: { kind: "scale", default: "1 {recipe}" } });
    expect(child.outputs).toEqual({ out: { from: "brine" } });
    expect(Object.keys(child.equipment ?? {}).sort()).toEqual(["bowl", "whisk"]);
    expect(child.maturity).toBe(original.maturity);
  });

  it("puts a use of it in the parent where the step was, keeping the edges", () => {
    expect(ids(parent)).toEqual(["beet", "brine", "peel", "pickle", "slice"]);
    expect(node(parent, "brine")).toEqual({
      id: "brine",
      kind: "use",
      product: productId("pickling-brine"),
      qty: "1 {recipe}",
      measured: "after",
      select: { implementation: "pickling-brine" },
    });
    expect(node(parent, "pickle")).toEqual(node(original, "pickle"));
    expect(Object.keys(parent.equipment ?? {}).sort()).toEqual(["board", "container", "knife", "mandoline"]);
    expect(parent.outputs).toEqual(original.outputs);
  });

  it("gives two valid recipes that shop the same as the one did", () => {
    for (const i of [parent, child]) {
      expect(Implementation.safeParse(i).success).toBe(true);
      expect(graphIssues(i)).toEqual([]);
    }
    const next = withRecipes({ ...parent, id: "beets-with-brine" }, child);
    expect(expand(next, "beets-with-brine").issues).toEqual([]);
    expect(totals(next, "beets-with-brine")).toEqual(totals(lib, "beets-pickled-quick"));
  });

  it("takes a given id for the new recipe", () => {
    const named = extractSubRecipe(original, ["brine"], productId("pickling-brine"), "quick-brine");
    expect(named.child.id).toBe("quick-brine");
    expect(named.child.produces).toEqual([{ port: "out", product: productId("pickling-brine") }]);
    expect(node(named.parent, "brine")).toMatchObject({ select: { implementation: "quick-brine" } });
  });

  it("points a parent output at the use when the chosen step was an output", () => {
    const whole = extractSubRecipe(original, ["pickle"], productId("pickled-beets"), "all-of-it");
    expect(ids(whole.parent)).toEqual(["pickle"]);
    expect(whole.parent.outputs).toEqual(original.outputs);
    expect(whole.parent.equipment).toBeUndefined();
    expect(ids(whole.child)).toEqual(ids(original));
  });

  it("refuses to replace a step of an L0 import with a use", () => {
    const raw = get("biscuits-flaky-buttermilk-l0");
    expect(() => extractSubRecipe(raw, ["dry"], productId("dry-mix"), "dry-mix")).toThrow(/L0/);
  });

  it.each([
    ["an unknown node", "beets-pickled-quick", ["nope"]],
    ["no nodes", "beets-pickled-quick", []],
    ["two results", "beets-pickled-quick", ["slice", "brine"]],
    ["a step whose ancestor something else also draws", "pie-shell-blind-baked", ["chill"]],
    ["a step that depends on the recipe's state", "whipped-cream-electric-mixer", ["high"]],
  ])("refuses %s", (_what, id, nodeIds) => {
    expect(() => extractSubRecipe(get(id), nodeIds, productId("part"), "part")).toThrow();
  });
});

describe("inlining is the inverse of extracting", () => {
  it.each([
    ["beets-pickled-quick", "brine"],
    ["beets-pickled-quick", "pickle"],
    ["pie-shell-graham-crumb", "moisten"],
    ["pie-dough-easy", "hydrate"],
    ["peanut-butter-pie", "fold"],
    ["cheese-sauce-cheddar-sous-vide", "bag"],
  ])("gives back %s after extracting %s", (id, at) => {
    const original = get(id);
    const { parent, child } = extractSubRecipe(original, [at], productId("part"), "part-recipe");
    const back = inlineSubRecipe(parent, at, withRecipes(child));
    expect(sorted(back)).toEqual(sorted(original));
  });
});

describe("inlining", () => {
  const sauce = Implementation.parse({
    id: "sauce",
    produces: [{ port: "out", product: productId("sauce") }],
    params: { batch: { kind: "scale", default: "1 {recipe}" } },
    equipment: { pan: { type: equipmentId("pan") } },
    nodes: [
      { id: "butter", kind: "input", product: productId("butter"), qty: "3 [tbs_us]" },
      { id: "salt", kind: "input", product: productId("salt"), qty: "1 g", scaling: "fixed" },
      {
        id: "melt",
        kind: "op",
        technique: techniqueId("melt"),
        text: "melt",
        in: [{ from: "butter", qty: "1 [tbs_us]" }, "salt"],
        uses: ["pan"],
        settings: { pan: "low", rack: "middle" },
      },
    ],
    outputs: { out: { from: "melt" } },
  });
  const dish = Implementation.parse({
    id: "dish",
    produces: [{ port: "out", product: productId("dish") }],
    params: {},
    equipment: { pan: { type: equipmentId("skillet") } },
    nodes: [
      { id: "salt", kind: "input", product: productId("salt"), qty: "5 g" },
      {
        id: "gravy",
        kind: "use",
        product: productId("sauce"),
        qty: "2 {recipe}",
        measured: "after",
        select: { implementation: "sauce" },
      },
      { id: "fry", kind: "op", technique: techniqueId("fry"), text: "fry", in: ["salt", "gravy"], uses: ["pan"] },
    ],
    outputs: { out: { from: "fry" } },
  });
  const back = inlineSubRecipe(dish, "gravy", withRecipes(sauce, dish));

  it("scales the sub-recipe's amounts to what the use asked for, but not fixed ones", () => {
    expect(node(back, "butter")).toMatchObject({ qty: "6 [tbs_us]" });
    expect(node(back, "melt")).toMatchObject({ in: [{ from: "butter", qty: "2 [tbs_us]" }, "gravy_salt"] });
    expect(node(back, "gravy_salt")).toMatchObject({ qty: "1 g" });
  });

  it("renames what collides, and draws the sub-recipe's result where the use was drawn", () => {
    expect(ids(back)).toEqual(["butter", "fry", "gravy_salt", "melt", "salt"]);
    expect(node(back, "fry")).toMatchObject({ in: ["salt", "melt"], uses: ["pan"] });
    expect(node(back, "melt")).toMatchObject({ uses: ["gravy_pan"], settings: { gravy_pan: "low", rack: "middle" } });
    expect(back.equipment).toEqual({ pan: { type: equipmentId("skillet") }, gravy_pan: { type: equipmentId("pan") } });
    expect(graphIssues(back)).toEqual([]);
    expect(Implementation.safeParse(back).success).toBe(true);
  });

  it("renames placement inputs and vessels while preserving local targets", () => {
    const child = Implementation.parse({
      ...sauce,
      nodes: sauce.nodes.map((n) =>
        n.id === "melt"
          ? {
              ...n,
              placements: [
                { id: "salt", subject: { from: "salt" }, at: { vessel: "pan", position: "center" } },
                { id: "butter", subject: { from: "butter" }, at: { relation: "beside", target: "salt" } },
              ],
            }
          : n,
      ),
    });
    const inline = inlineSubRecipe(dish, "gravy", withRecipes(child, dish));
    expect(node(inline, "melt")).toMatchObject({
      placements: [
        { id: "salt", subject: { from: "gravy_salt" }, at: { vessel: "gravy_pan" } },
        { id: "butter", at: { target: "salt" } },
      ],
    });
  });

  it.each([
    ["a node that isn't a use", "fry"],
    ["an unknown node", "nope"],
  ])("refuses %s", (_what, at) => {
    expect(() => inlineSubRecipe(dish, at, withRecipes(sauce, dish))).toThrow();
  });

  it("refuses a bought use, a missing recipe, and a sub-recipe it can't scale", () => {
    const use = node(dish, "gravy")!;
    const swap = (changes: object) =>
      Implementation.parse({ ...dish, nodes: dish.nodes.map((n) => (n === use ? { ...use, ...changes } : n)) });
    const l = withRecipes(sauce);
    expect(() => inlineSubRecipe(swap({ select: { buy: {} } }), "gravy", l)).toThrow();
    expect(() => inlineSubRecipe(swap({ select: { implementation: "gone" } }), "gravy", l)).toThrow();
    expect(() => inlineSubRecipe(swap({ qty: "1 [cup_us]" }), "gravy", l)).toThrow();
  });
});

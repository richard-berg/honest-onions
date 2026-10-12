import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, contentId, displayQuantity, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, dependents, expand, graphIssues } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const line = (exp: ReturnType<typeof expand>, product: string) => shoppingList(exp).lines.find((l) => l.product === product)?.totals.join(" + ");

describe("fixtures", () => {
  it("are structurally sound", () => {
    expect(lib.issues).toEqual([]);
    for (const impl of lib.implementations.values()) expect(graphIssues(impl)).toEqual([]);
  });

  it("hash identically to the independent Python canonicalizer (cross-implementation check)", () => {
    expect(contentId(lib.implementations.get("chocolate-pots-de-creme"))).toBe(
      "sha-256:98dc65d3f103667221b3435137b641d5b8ec6c8803919f7795373165ac058e57",
    );
  });
});

describe("whipped-cream composition", () => {
  it("pots de crème: picks the mixer, binds sweetener and flavoring, sums the cream", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    expect(exp.issues).toEqual([]);
    const sel = exp.selections[0]!;
    expect(sel.chosen).toBe("whipped-cream-electric-mixer");
    expect(sel.candidates.find((c) => c.impl === "whipped-cream-blender")?.reason).toMatch(/below min/);
    expect(line(exp, "heavy-cream")).toBe("2 cups");
    expect(line(exp, "sugar-granulated")).toBe("6 tbsp (need 5⅔)");
    expect(line(exp, "vanilla-extract")).toBe("2 tbsp (need 1⅙)");
    expect(shoppingList(exp).optional.map((o) => o.product)).toEqual(["cocoa-powder"]);
    const order = exp.nodes.map((n) => n.path);
    expect(order.indexOf("cream/high")).toBeGreaterThan(order.indexOf("temper"));
  });

  it("irish coffee x1: only the by-hand method applies to 1 fl oz", () => {
    const exp = expand(lib, "irish-coffee");
    expect(exp.selections[0]!.chosen).toBe("whipped-cream-by-hand");
    expect(exp.dropped.map((d) => d.path)).toContain("cream/chill");
  });

  it("irish coffee x4: 4 fl oz = 1/2 cup, so the mixer applies again", () => {
    const exp = expand(lib, "irish-coffee", { params: { drinks: "4 {drink}" } });
    expect(exp.selections[0]!.chosen).toBe("whipped-cream-electric-mixer");
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("4 fl oz");
  });

  it("forcing the mixer for pourable cream skips the high-speed step", () => {
    const exp = expand(lib, "irish-coffee", { select: { "whipped-cream": "whipped-cream-electric-mixer" } });
    expect(exp.dropped.filter((d) => d.reason === "state-guard").map((d) => d.path)).toEqual(["cream/high"]);
    const float = exp.nodes.find((n) => n.path === "float")!;
    expect(float.inputs.map((e) => e.from)).toContain("cream/medium");
  });

  it("rhubarb fool x2: remainder sugar binds into the child; salt scales, the soak water stays fixed", () => {
    const exp = expand(lib, "rhubarb-fool", { params: { servings: "16 {serving}" } });
    expect(exp.selections[0]!.chosen).toBe("whipped-cream-electric-mixer");
    expect(line(exp, "sugar-granulated")).toBe("3 cups (need 2¼)");
    expect(line(exp, "salt-table")).toBe("2 pinches");
    expect(line(exp, "heavy-cream")).toBe("4 cups");
    expect(line(exp, "rhubarb")).toBe("5 lb (need 4½)");
    const sweetener = exp.nodes.find((n) => n.path === "cream/sweetener")!;
    expect(sweetener.inputs).toEqual([{ from: "sugar", qty: "remainder" }]);
  });

  it("reverse dependencies", () => {
    expect(dependents(lib, "whipped-cream").map((d) => d.impl).sort()).toEqual(["chocolate-pots-de-creme", "irish-coffee", "rhubarb-fool"]);
  });
});

describe("buttermilk composition", () => {
  const qtyAt = (exp: ReturnType<typeof expand>, path: string) => displayQuantity(exp.nodes.find((n) => n.path === path)!.qty!);

  it("every parent measures after the transform and defaults to the powder", () => {
    const parents = dependents(lib, "buttermilk").map((d) => d.impl).sort();
    expect(parents).toEqual([
      "biscuits-flaky-buttermilk",
      "cornbread-brown-butter",
      "pancakes-dairy-free",
      "soup-roasted-broccoli-buttermilk",
      "tortillas-buttermilk-bacon-fat",
      "waffles-whole-wheat-blender",
    ]);
    for (const p of parents.filter((p) => p !== "pancakes-dairy-free")) {
      const exp = expand(lib, p);
      expect(exp.issues).toEqual([]);
      expect(exp.selections[0]).toMatchObject({ measured: "after", chosen: "buttermilk-from-powder" });
    }
  });

  it("same dimension: the soup's 1½ cups scale the powder exactly", () => {
    const exp = expand(lib, "soup-roasted-broccoli-buttermilk");
    expect(qtyAt(exp, "buttermilk/powder")).toBe("⅜ cup");
    expect(line(exp, "buttermilk-powder")).toBe("1 cup (need ⅜)");
  });

  it("mass demand converts through the Product's density and is marked approximate", () => {
    const exp = expand(lib, "cornbread-brown-butter");
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("4 oz");
    expect(qtyAt(exp, "buttermilk/water")).toBe("about ½ cup");
    expect(qtyAt(exp, "buttermilk/powder")).toBe("about ⅛ cup");
    const waffles = expand(lib, "waffles-whole-wheat-blender");
    expect(line(waffles, "buttermilk-powder")).toBe("1 cup (need about ⅝)");
  });

  it("purchase keeps the parent's units", () => {
    const exp = expand(lib, "waffles-whole-wheat-blender", { select: { buttermilk: "buttermilk-purchase" } });
    expect(line(exp, "buttermilk")).toBe("575 g");
    expect(line(exp, "buttermilk-powder")).toBeUndefined();
    const blend = exp.nodes.find((n) => n.path === "blend")!;
    expect(blend.inputs[0]).toMatchObject({ from: "buttermilk/buttermilk" });
  });

  it("a dairy-free parent passes its tags down", () => {
    const exp = expand(lib, "pancakes-dairy-free");
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]!.chosen).toBe("buttermilk-dairy-free");
    expect(exp.selections[0]!.candidates.find((c) => c.impl === "buttermilk-from-powder")?.reason).toBe("not dairy-free");
  });

  it("--avoid dairy picks the dairy-free child and flags a root that isn't", () => {
    const exp = expand(lib, "biscuits-flaky-buttermilk", { avoid: ["dairy"] });
    expect(exp.selections[0]!.chosen).toBe("buttermilk-dairy-free");
    expect(line(exp, "nut-milk")).toBe("2 cups (need 1¼)");
    expect(exp.issues).toEqual(["biscuits-flaky-buttermilk itself is not tagged dairy-free"]);
  });

  it("--avoid with no admissible child is an issue, not a silent purchase", () => {
    const exp = expand(lib, "rhubarb-fool", { avoid: ["dairy"] });
    expect(exp.issues).toContain("cream: no whipped-cream implementation is dairy-free");
  });

  it("a forced selection overrides the diet policy, with a note", () => {
    const exp = expand(lib, "pancakes-dairy-free", { select: { buttermilk: "buttermilk-purchase" } });
    expect(exp.selections[0]!.candidates[0]).toEqual({ impl: "buttermilk-purchase", ok: true, reason: "forced, although not dairy-free" });
  });

  it("a make-ahead mix is a sub-recipe measured in batches", () => {
    const exp = expand(lib, "pancakes-light-fluffy", { params: { pancakes: "16 {pancake}" } });
    expect(exp.selections[0]).toMatchObject({ product: "pancake-mix-dry", chosen: "pancake-mix-basic" });
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("2 batches");
    expect(line(exp, "buttermilk-powder")).toBe("6 tbsp");
    expect(qtyAt(exp, "water")).toBe("1½ cups");
  });

  it("optional inputs drop out of the shopping list", () => {
    const list = shoppingList(expand(lib, "cornbread-brown-butter"));
    expect(list.lines.find((l) => l.product === "honey")).toBeUndefined();
    expect(list.lines.find((l) => l.product === "butter-unsalted")?.totals).toEqual(["7 tbsp"]);
    expect(list.optional.map((o) => o.product)).toEqual(["butter-unsalted", "honey"]);
  });

  it("a purchase must be a single input of its own Product", () => {
    const good = lib.implementations.get("buttermilk-purchase")!;
    const bad = { ...good, nodes: [{ id: "x", kind: "input" as const, product: "nut-milk", qty: "$buttermilk" }], outputs: { out: { from: "x" } } };
    expect(graphIssues(bad)).toEqual(["buttermilk-purchase: a purchase has exactly one node, an input of the Product it produces"]);
  });
});

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, type Pin, cmp, contentId, convertQuantity, displayQuantity, parseQuantity, parseStrictJson, quantityRatio, rat } from "@honestonions/recipe-schema";
import { allergens, buildLibrary, dependents, expand, graphIssues } from "../src/core/index.ts";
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
      "sha-256:10c03cf2491faf8af53001b65b7e46d16eecf440d9cb7b48108892bcbd0d85b7",
    );
  });
});

describe("whipped-cream composition", () => {
  it("pots de crème: the pinned mixer, binds sweetener and flavoring, sums the cream", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]).toMatchObject({ impl: "whipped-cream-electric-mixer", override: false, problems: [] });
    expect(line(exp, "heavy-cream")).toBe("2 cups");
    expect(line(exp, "sugar-granulated")).toBe("6 tbsp (need 5⅔)");
    expect(line(exp, "vanilla-extract")).toBe("2 tbsp (need 1⅙)");
    expect(shoppingList(exp).optional.map((o) => o.product)).toEqual(["cocoa-powder"]);
    const order = exp.nodes.map((n) => n.path);
    expect(order.indexOf("cream/high")).toBeGreaterThan(order.indexOf("temper"));
  });

  it("irish coffee x1: pinned by hand, the only method that works for 1 fl oz", () => {
    const exp = expand(lib, "irish-coffee");
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]!.impl).toBe("whipped-cream-by-hand");
    expect(exp.dropped.map((d) => d.path)).toContain("cream/chill");
  });

  it("scaling a pinned Implementation outside its range is an issue, not a silent switch", () => {
    const exp = expand(lib, "chocolate-pots-de-creme", { params: { servings: "1 {serving}" } });
    expect(exp.selections[0]!.impl).toBe("whipped-cream-electric-mixer");
    expect(exp.issues).toEqual(["cream: whipped-cream-electric-mixer: 1/16 [cup_us] is below its min 1/2 [cup_us]"]);
  });

  it("what-if: the mixer for pourable cream skips the high-speed step, and flags the minimum", () => {
    const exp = expand(lib, "irish-coffee", { select: { "whipped-cream": "whipped-cream-electric-mixer" } });
    expect(exp.selections[0]).toMatchObject({ override: true, problems: ["1 [foz_us] is below its min 1/2 [cup_us]"] });
    expect(exp.dropped.filter((d) => d.reason === "state-guard").map((d) => d.path)).toEqual(["cream/high"]);
    const float = exp.nodes.find((n) => n.path === "float")!;
    expect(float.inputs.map((e) => e.from)).toContain("cream/medium");
  });

  it("rhubarb fool x2: remainder sugar binds into the child; salt scales, the soak water stays fixed", () => {
    const exp = expand(lib, "rhubarb-fool", { params: { servings: "16 {serving}" } });
    expect(exp.selections[0]!.impl).toBe("whipped-cream-electric-mixer");
    expect(line(exp, "sugar-granulated")).toBe("3 cups (need 2¼)");
    expect(line(exp, "salt-table")).toBe("2 pinches");
    expect(line(exp, "heavy-cream")).toBe("4 cups");
    expect(line(exp, "rhubarb")).toBe("5 lb (need 4½)");
    const sweetener = exp.nodes.find((n) => n.path === "cream/sweetener")!;
    expect(sweetener.inputs).toEqual([{ from: "sugar", qty: "remainder" }]);
  });

  it("reverse dependencies", () => {
    expect(dependents(lib, "whipped-cream").map((d) => d.impl).sort()).toEqual([
      "chocolate-pots-de-creme",
      "irish-coffee",
      "peanut-butter-pie",
      "rhubarb-fool",
      "risotto-perfect",
    ]);
  });
});

describe("buttermilk composition", () => {
  const qtyAt = (exp: ReturnType<typeof expand>, path: string) => displayQuantity(exp.nodes.find((n) => n.path === path)!.qty!);

  it("every use is pinned to what its source implies, and measured after the transform", () => {
    const parents = dependents(lib, "buttermilk").map((d) => d.impl).sort();
    expect(parents).toEqual([
      "biscuits-flaky-buttermilk",
      "cornbread-brown-butter",
      "pancakes-dairy-free",
      "soup-roasted-broccoli-buttermilk",
      "tortillas-buttermilk-bacon-fat",
      "waffles-whole-wheat-blender",
    ]);
    const pinned = Object.fromEntries(parents.map((p) => [p, expand(lib, p)]));
    for (const exp of Object.values(pinned)) {
      expect(exp.issues).toEqual([]);
      expect(exp.selections[0]!.measured).toBe("after");
    }
    expect(pinned["pancakes-dairy-free"]!.selections[0]!.impl).toBe("buttermilk-dairy-free");
    expect(pinned["cornbread-brown-butter"]!.selections[0]!.impl).toBe("buttermilk-from-powder");
    expect(pinned["biscuits-flaky-buttermilk"]!.selections[0]!.impl).toBe("buy");
  });

  it("a dangling or mismatched pin makes the library invalid", () => {
    const pots = lib.implementations.get("chocolate-pots-de-creme")!;
    const repin = (select: Pin) => ({
      ...pots,
      nodes: pots.nodes.map((n) => (n.kind === "use" ? { ...n, select } : n)),
    });
    const issuesFor = (select: Pin) =>
      buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [{ ...repin(select), id: "pots-repinned" }] }]).issues;
    expect(issuesFor({ implementation: "any" })).toEqual(["pots-repinned/cream: unknown implementation any"]);
    expect(issuesFor({ implementation: "buttermilk-from-powder" })).toEqual(["pots-repinned/cream: buttermilk-from-powder does not produce whipped-cream"]);
    // The pots measure raw cream; a bought Product can only be measured as bought.
    expect(issuesFor({ buy: {} })).toEqual(["pots-repinned/cream: a bought Product is measured as bought (measured: after)"]);
  });

  it("a version lock must match the pinned recipe's content hash", () => {
    const mixer = contentId(lib.implementations.get("whipped-cream-electric-mixer"));
    const pots = lib.implementations.get("chocolate-pots-de-creme")!;
    const lock = (version: string) => ({
      ...pots,
      id: "pots-locked",
      nodes: pots.nodes.map((n) => (n.kind === "use" ? { ...n, select: { implementation: "whipped-cream-electric-mixer", version } } : n)),
    });
    const issuesFor = (version: string) => buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [lock(version)] }]).issues;
    expect(issuesFor(mixer)).toEqual([]);
    const stale = "sha-256:" + "0".repeat(64);
    expect(issuesFor(stale)).toEqual([`pots-locked/cream: locked to ${stale} but whipped-cream-electric-mixer is ${mixer}`]);
  });

  it("same dimension: the soup's 1½ cups scale the powder exactly", () => {
    const exp = expand(lib, "soup-roasted-broccoli-buttermilk", { select: { buttermilk: "buttermilk-from-powder" } });
    expect(qtyAt(exp, "buttermilk/powder")).toBe("⅜ cup");
    expect(line(exp, "buttermilk-powder")).toBe("1 cup (need ⅜)");
  });

  it("mass demand converts through the Product's density and is marked approximate", () => {
    const exp = expand(lib, "cornbread-brown-butter");
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("4 oz");
    expect(qtyAt(exp, "buttermilk/water")).toBe("about ½ cup");
    expect(qtyAt(exp, "buttermilk/powder")).toBe("about ⅛ cup");
    const waffles = expand(lib, "waffles-whole-wheat-blender", { select: { buttermilk: "buttermilk-from-powder" } });
    expect(line(waffles, "buttermilk-powder")).toBe("1 cup (need about ⅝)");
  });

  it("a buy pin keeps the parent's units, and a what-if can switch between buying and making", () => {
    const exp = expand(lib, "waffles-whole-wheat-blender");
    expect(line(exp, "buttermilk")).toBe("575 g");
    expect(line(exp, "buttermilk-powder")).toBeUndefined();
    const blend = exp.nodes.find((n) => n.path === "blend")!;
    expect(blend.inputs[0]).toMatchObject({ from: "buttermilk" });
    const bought = expand(lib, "cornbread-brown-butter", { select: { buttermilk: "buy" } });
    expect(bought.selections[0]).toMatchObject({ impl: "buy", override: true });
    expect(line(bought, "buttermilk")).toBe("4 oz");
  });

  it("allergens are derived from bought leaves, never claimed absent", () => {
    const of = (id: string, opts = {}) => Object.fromEntries(allergens(expand(lib, id, opts), lib));
    expect(of("pancakes-dairy-free")).toEqual({ egg: ["egg"], "tree-nut": ["nut-milk"] });
    expect(of("biscuits-flaky-buttermilk")).toEqual({
      dairy: ["butter-unsalted", "buttermilk"],
      gluten: ["flour-all-purpose"],
      wheat: ["flour-all-purpose"],
    });
    expect(of("cornbread-brown-butter").dairy).toEqual(["butter-unsalted", "buttermilk-powder", "sour-cream"]);
  });

  it("powder can't stand in for buttermilk: the powder-based pancakes don't depend on buttermilk", () => {
    expect(dependents(lib, "buttermilk").map((d) => d.impl)).not.toContain("pancakes-light-fluffy");
  });

  it("a make-ahead mix is a sub-recipe measured in batches", () => {
    const exp = expand(lib, "pancakes-light-fluffy", { params: { pancakes: "16 {pancake}" } });
    expect(exp.selections[0]).toMatchObject({ product: "pancake-mix-dry", impl: "pancake-mix-basic" });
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
});

describe("pie-dough composition", () => {
  const edgeInto = (exp: ReturnType<typeof expand>, path: string) => exp.nodes.find((n) => n.path === path)!.inputs;

  it("a double crust takes both pieces of one batch through one use", () => {
    const exp = expand(lib, "apple-pie-gooey");
    expect(exp.issues).toEqual([]);
    const sel = exp.selections[0]!;
    expect(sel).toMatchObject({ product: "pie-dough", impl: "pie-dough-easy", override: false });
    expect(displayQuantity(sel.demand)).toBe("2 crusts");
    expect(edgeInto(exp, "roll_bottom")).toEqual([{ from: "dough/chill", qty: { terms: [{ approx: false, lo: { n: 1n, d: 1n }, unit: "{crust}" }] } }]);
    expect(edgeInto(exp, "roll_top")).toEqual([{ from: "dough/chill", qty: "remainder" }]);
    expect(line(exp, "butter-unsalted")).toBe("3 sticks (need 2½)");
    // Apple-Pecan's single crust is half a batch: 1¼ cups flour, plus 2 tbsp in the filling.
    expect(line(expand(lib, "apple-pie-pecan-bourbon-caramel"), "flour-all-purpose")).toBe("2 cups (need 1⅜)");
  });

  it("Product units survive a what-if re-pin: the gluten-free dough is asked for the same 2 crusts", () => {
    const exp = expand(lib, "apple-pie-gooey", { select: { "pie-dough": "pie-dough-gluten-free" } });
    expect(exp.issues).toEqual([]);
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("2 crusts");
    expect(line(exp, "white-rice-flour")).toBe("4 oz");
    expect(Object.keys(Object.fromEntries(allergens(exp, lib)))).toEqual(["dairy", "egg"]);
    expect(Object.keys(Object.fromEntries(allergens(expand(lib, "apple-pie-gooey"), lib)))).toEqual(["dairy", "egg", "gluten", "wheat"]);
  });

  it("scaling in whole pies scales the dough in crusts", () => {
    const exp = expand(lib, "apple-pie-gooey", { params: { pies: "2 {pie}" } });
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("4 crusts");
    expect(line(exp, "butter-unsalted")).toBe("5 sticks");
  });

  it("three levels: a crumb-crust pie re-pinned to the blind-baked shell pulls half the flaky dough", () => {
    const exp = expand(lib, "lemon-chiffon-pie", { select: { "pie-shell-baked": "pie-shell-blind-baked" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections.map((s) => [s.at, s.impl, displayQuantity(s.demand)])).toEqual([
      ["shell", "pie-shell-blind-baked", "1 shell"],
      ["shell/dough", "pie-dough-old-fashioned", "1 crust"],
    ]);
    expect(line(exp, "flour-all-purpose")).toBe("4 oz");
    expect(line(exp, "graham-crackers")).toBeUndefined();
    // The optional brown-the-bottom step passes the shell straight through.
    expect(edgeInto(exp, "layer").map((e) => e.from)).toContain("shell/unload.shell");
  });

  it("optional nodes drop out: the serving cream and its sugar are listed, the fold passes through", () => {
    const exp = expand(lib, "lemon-chiffon-pie");
    expect(exp.selections.map((s) => s.product)).toEqual(["pie-shell-baked"]);
    expect(shoppingList(exp).optional.map((o) => o.product)).toEqual(["whipped-cream", "sugar-granulated"]);
    expect(edgeInto(exp, "serve").map((e) => e.from)).toEqual(["set"]);
    const all = expand(lib, "lemon-chiffon-pie", { includeOptional: true });
    expect(line(all, "whipped-cream")).toBe("2 cups");
    expect(edgeInto(all, "serve").map((e) => e.from)).toEqual(["set", "sweeten_cream"]);
  });

  it("an optional use drops out, and is listed as optional", () => {
    const pots = lib.implementations.get("chocolate-pots-de-creme")!;
    const optionalCream = { ...pots, id: "pots-optional", nodes: pots.nodes.map((n) => (n.kind === "use" ? { ...n, optional: true } : n)) };
    const l = buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [optionalCream] }]);
    const exp = expand(l, "pots-optional");
    expect(exp.selections).toEqual([]);
    expect(shoppingList(exp).optional.map((o) => o.product)).toContain("whipped-cream");
    expect(expand(l, "pots-optional", { includeOptional: true }).selections[0]).toMatchObject({ impl: "whipped-cream-electric-mixer" });
  });

  it("optional ops drop out with their optional inputs; the output passes through", () => {
    const exp = expand(lib, "peanut-butter-pie");
    expect(exp.issues).toEqual([]);
    expect(exp.dropped.map((d) => d.path)).toEqual(expect.arrayContaining(["melt", "drizzle", "chocolate"]));
    expect(exp.nodes.at(-1)!.path).toBe("set");
    expect(exp.selections.find((s) => s.at === "cream")).toMatchObject({ state: { peak: "stiff" }, problems: [] });
  });

  it("a choice option with several inputs swaps the crust's flour", () => {
    const gf = expand(lib, "peanut-butter-pie", { choose: { "shell/flour": "gf-blend" } });
    expect(line(gf, "xanthan-gum")).toBe("1 tsp (need ⅛)");
    expect(Object.fromEntries(allergens(gf, lib)).gluten).toBeUndefined();
    expect(Object.fromEntries(allergens(expand(lib, "peanut-butter-pie"), lib)).gluten).toEqual(["flour-all-purpose"]);
  });

  it("reverse dependencies follow pins, not just Products", () => {
    const deps = Object.fromEntries(dependents(lib, "pie-dough").map((d) => [d.impl, d.pin]));
    expect(deps).toEqual({
      "apple-pie-gooey": "pie-dough-easy",
      "apple-pie-pecan-bourbon-caramel": "pie-dough-easy",
      "pie-shell-blind-baked": "pie-dough-old-fashioned",
    });
  });

  it("a use or an output may only tighten the Product's hold", () => {
    const gooey = lib.implementations.get("apple-pie-gooey")!;
    const loose = {
      ...gooey,
      id: "gooey-loose",
      nodes: gooey.nodes.map((n) => (n.kind === "use" ? { ...n, hold: { max: "3 d" } } : n)),
    };
    const issues = buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [loose] }]).issues;
    expect(issues).toEqual(["gooey-loose/dough: hold 3 d loosens pie-dough's 2 d"]);
  });
});

describe("stock composition", () => {
  const leaf = (exp: ReturnType<typeof expand>, path: string) => displayQuantity(exp.nodes.find((n) => n.path === path)!.qty!);

  it("a choice option can be a pinned use: the demi-glace makes a quarter batch of beef stock", () => {
    const exp = expand(lib, "demi-glace-beef");
    expect(exp.issues).toEqual([]);
    expect(exp.selections.map((s) => [s.at, s.option, s.impl, displayQuantity(s.demand)])).toEqual([["stock", "homemade", "stock-beef-pressure-cooked", "750 g"]]);
    expect(line(exp, "beef-ground")).toBe("225 g");
    expect(line(exp, "stock-beef")).toBeUndefined();
    expect(exp.nodes.find((n) => n.path === "reduce")!.inputs.map((e) => e.from)).toEqual(["reduce_wine", "stock/strain.stock"]);
  });

  it("the other option buys the stock in its own units", () => {
    const exp = expand(lib, "demi-glace-beef", { choose: { stock: "bought" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]).toMatchObject({ option: "bought", impl: "buy" });
    expect(shoppingList(exp).lines.find((l) => l.product === "stock-beef")!.parts).toEqual([{ path: "stock", qty: displayQuantity(parseQuantity("13/10 L")) }]);
    expect(line(exp, "beef-ground")).toBeUndefined();
  });

  it("the demi-glace's two options disagree through stock's density (a question for the author)", () => {
    const facts = lib.products.get("stock-beef")!.conversions!;
    const bought = convertQuantity(parseQuantity("13/10 L"), parseQuantity("1 g"), facts)!;
    expect(displayQuantity(bought)).toBe("about 1318¾ g");
    expect(cmp(quantityRatio(bought, parseQuantity("750 g"))!, rat(7, 4))).toBe(1);
  });

  it("a homemade what-if converts a parent's quarts into the ChefSteps grams", () => {
    const exp = expand(lib, "soup-roasted-broccoli-buttermilk", { select: { "stock-chicken": "stock-chicken-pressure-cooked" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections.find((s) => s.at === "stock")).toMatchObject({ option: "chicken", impl: "stock-chicken-pressure-cooked", override: true });
    expect(exp.factor).toEqual(rat(1));
    expect(leaf(exp, "stock/bones")).toBe("about 1 kg");
    expect(leaf(exp, "stock/onion")).toBe("about 336 g");
    expect(line(exp, "stock-chicken")).toBeUndefined();
  });

  it("choices between uses: vegetable for chicken, or broth for wine", () => {
    const veg = expand(lib, "risotto-corn-pressure-cooker", { choose: { stock: "vegetable" } });
    expect(line(veg, "stock-vegetable")).toBe("4 cups (need 3½)");
    expect(line(veg, "stock-chicken")).toBeUndefined();
    const broth = expand(lib, "risotto-perfect", { choose: { wine: "broth" } });
    expect(line(broth, "stock-chicken")).toBe("2 qt (need 1¼)");
    expect(line(broth, "wine-white-dry")).toBeUndefined();
  });

  it("two stocks in one parent, and a beef what-if in grams", () => {
    const exp = expand(lib, "french-onion-soup", { select: { "stock-beef": "stock-beef-pressure-cooked" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections.map((s) => [s.at, s.impl])).toEqual([
      ["chicken_broth", "buy"],
      ["beef_broth", "stock-beef-pressure-cooked"],
    ]);
    expect(leaf(exp, "beef_broth/ground_beef")).toBe("about 144 g");
  });

  it("the library checks pins on choice options too", () => {
    const demi = lib.implementations.get("demi-glace-beef")!;
    const repinned = {
      ...demi,
      id: "demi-repinned",
      nodes: demi.nodes.map((n) =>
        n.kind === "choice" ? { ...n, options: { ...n.options, homemade: { product: "stock-beef", qty: "750 g", measured: "after" as const, select: { implementation: "stock-chicken-pressure-cooked" } } } } : n,
      ),
    };
    const issues = buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [repinned] }]).issues;
    expect(issues).toEqual(["demi-repinned/stock:homemade: stock-chicken-pressure-cooked does not produce stock-beef"]);
  });

  it("reverse dependencies see choice options and follow their pins", () => {
    expect(Object.fromEntries(dependents(lib, "stock-beef").map((d) => [d.impl, d.pin]))).toEqual({
      "demi-glace-beef": "stock-beef-pressure-cooked",
      "french-onion-soup": "buy",
    });
    expect(dependents(lib, "stock-vegetable").map((d) => d.impl).sort()).toEqual([
      "risotto-butternut-pressure-cooker",
      "risotto-corn-pressure-cooker",
      "soup-roasted-broccoli-buttermilk",
    ]);
  });

  it("allergens come through bought stock-adjacent leaves, not the stock", () => {
    const of = (id: string) => Object.keys(Object.fromEntries(allergens(expand(lib, id), lib)));
    expect(of("stock-vegetable-hearty")).toEqual([]);
    expect(of("chicken-breasts-bourbon-mustard")).toEqual(["dairy", "gluten", "soy", "wheat"]);
    expect(of("risotto-perfect")).toEqual(["dairy"]);
  });
});

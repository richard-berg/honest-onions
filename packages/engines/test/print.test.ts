import { productId, techniqueId } from "./references.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, FORMAT, formatRational, parseStrictJson, rat } from "@honestonions/recipe-schema";
import { type ExpandOptions, buildLibrary, compareCodeUnits, expand } from "../src/core/index.ts";
import { renderExpansion, renderImplementation, renderPrint } from "../src/render/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");

const bundles = readdirSync(dir)
  .filter((file) => file.endsWith(".json"))
  .sort(compareCodeUnits)
  .map((file) => Bundle.parse(parseStrictJson(readFileSync(join(dir, file), "utf8"))));

const lib = buildLibrary(bundles);

function print(id: string, options: ExpandOptions = {}): string {
  const exp = expand(lib, id, options);
  expect(exp.issues).toEqual([]);
  return renderPrint(exp, lib);
}

describe("printable fixture recipes", () => {
  it.each(["menu-fall-dinner", "lemon-chiffon-pie", "spaghetti-carbonara-bacon"])(
    "prints the complete %s recipe",
    (id) => {
      const text = print(id);
      expect(text).toMatchSnapshot();
      expect(print(id)).toBe(text);

      expect(text).toContain("\nIngredients\n");
      expect(text).toContain("\nMethod\n");
      expect(text).not.toContain("sub-recipe choices:");
      expect(text).not.toContain("←");
      expect(text).not.toContain("(need ");
      expect(text).not.toMatch(/\{[\w-]+\}/);
      expect(text).not.toMatch(/discard [\w-]+[/.]/i);

      const numbers = [...text.matchAll(/^(\d+)\. /gm)].map((match) => Number(match[1]));
      expect(numbers.length).toBeGreaterThan(0);
      expect(numbers).toEqual(numbers.map((_, i) => i + 1));
    },
  );

  it("cools the crust before making the curd and empties the pasta bowl before reuse", () => {
    const pie = print("lemon-chiffon-pie");
    const cool = pie.indexOf("Let the crust cool completely");
    expect(cool).toBeGreaterThan(0);
    expect(cool).toBeLessThan(pie.indexOf("Stir in one bowl of softened gelatin"));
    const pasta = print("spaghetti-carbonara-bacon");
    const discard = pasta.indexOf("Discard the unused water");
    expect(discard).toBeGreaterThan(pasta.indexOf("Pour 1 cup of the cooking water"));
    expect(discard).toBeLessThan(pasta.indexOf("return the pasta to the empty bowl"));
  });

  it("retains the menu's measured pie portion", () => {
    const menu = print("menu-fall-dinner");
    expect(menu).toContain("6 servings of the apple pie");
    const drain = menu.indexOf("let drain, stirring the rice");
    const heat = menu.indexOf("Heat 3 tbsp unsalted butter");
    expect(drain).toBeGreaterThan(0);
    expect(drain).toBeLessThan(heat);
    expect(heat).toBeLessThan(menu.indexOf("Add the drained rice"));
    expect(menu).toContain("Take out 40% of the original batch of whipped cream at soft peaks");
    expect(menu).toContain("Use all the remaining whipped cream at stiff peaks");
    expect(menu).toContain("Scaling note for Flaky buttermilk biscuits");
    expect(menu.indexOf("strain the stock")).toBeGreaterThan(0);
    const toss = menu.indexOf("Toss the broccoli florets");
    expect(menu).toContain("Trim the stalks of about 1¼ lb broccoli");
    expect(menu.indexOf("Trim the stalks of about 1¼ lb broccoli")).toBeLessThan(toss);
    expect(menu.indexOf("strain the stock")).toBeLessThan(toss);
    expect(menu).toContain("6 tbsp extra-virgin olive oil");
    expect(menu.match(/20% of the original extra-virgin olive oil/g)).toHaveLength(3);
    expect(menu).toContain("40% of the original extra-virgin olive oil");
    expect(menu).toContain("any remaining extra-virgin olive oil");
  });

  it("counts only the additional time after taking out the soft cream", () => {
    const exp = expand(lib, "menu-fall-dinner");
    for (const text of [renderPrint(exp, lib), renderExpansion(exp, lib)]) {
      expect(text).toMatch(/beat on high to soft peaks.*\[30–45 sec; active\]/);
      expect(text).toMatch(/beat on high to stiff peaks.*\[15–45 sec; active\]/);
    }
    // Without the pie's share the mixer goes straight to stiff peaks.
    expect(print("menu-fall-dinner", { choose: { cream: "hand" } })).toMatch(
      /beat on high to stiff peaks.*\[45–90 sec; active\]/,
    );
    const mixer = lib.implementations.get("whipped-cream-electric-mixer")!;
    expect(renderImplementation(mixer, lib)).toContain("soft 30–45 sec, stiff 45–90 sec");
  });

  it.each(["soft", "stiff"])("keeps the %s row's approximation in the extra time", (peak) => {
    const changed = structuredClone(bundles);
    const mixer = changed.flatMap((b) => b.implementations).find((i) => i.id === "whipped-cream-electric-mixer");
    const high = mixer?.nodes.find((n) => n.id === "high");
    if (high?.kind !== "op" || !high.time) throw new Error("Missing high step");
    high.time.duration = { by: "peak", soft: "30 s", stiff: "45 s", [peak]: peak === "soft" ? "~30 s" : "~45 s" };
    const library = buildLibrary(changed.map((b) => Bundle.parse(b)));
    const exp = expand(library, "menu-fall-dinner");
    expect([...library.issues, ...exp.issues]).toEqual([]);
    for (const text of [renderPrint(exp, library), renderExpansion(exp, library)]) {
      expect(text).toMatch(/beat on high to stiff peaks.*\[about 15 sec; active\]/);
    }
  });

  it("retains the pie's remainder draw", () => {
    const pie = print("lemon-chiffon-pie");
    expect(pie).toContain("- 5 eggs");
    expect(pie).toContain("the rest of the eggs");
    expect(pie).not.toContain("2 cups whipped cream");
    expect(print("lemon-chiffon-pie", { choose: { topping: "include" } })).toContain("2 cups whipped cream");
  });

  it.each([
    ["soft", 309n],
    ["stiff", 309n],
    ["stiff", 311n],
  ] as const)("labels the written total when the %s duration overflows whole seconds (10^%s)", (peak, power) => {
    const changed = structuredClone(bundles);
    const mixer = changed.flatMap((b) => b.implementations).find((i) => i.id === "whipped-cream-electric-mixer");
    const high = mixer?.nodes.find((n) => n.id === "high");
    if (high?.kind !== "op" || typeof high.time?.duration !== "object") throw new Error("Missing duration table");
    // Close to 100 seconds. Overflow in one or both terms produces Infinity or NaN.
    high.time.duration[peak] = `${formatRational(rat(10n ** power, 10n ** (power - 2n) + 1n))} s`;
    const library = buildLibrary(changed.map((b) => Bundle.parse(b)));
    const exp = expand(library, "menu-fall-dinner");
    expect([...library.issues, ...exp.issues]).toEqual([]);
    for (const text of [renderPrint(exp, library), renderExpansion(exp, library)]) {
      const total = peak === "stiff" ? "about 100 sec" : "45–90 sec";
      expect(text).toContain(`[${total} total; active]`);
      expect(text).not.toMatch(/Infinity|NaN/);
    }
  });

  it("uses the scaled pasta quantities without repeating named units", () => {
    const text = print("spaghetti-carbonara-bacon", {
      params: { servings: "2 {serving}" },
    });

    expect(text).toContain("1¼ oz Pecorino Romano");
    expect(text).toContain("2 eggs, 1 egg yolk");
    expect(text).toContain("½ tsp black pepper");
    expect(text).not.toContain("eggs egg");
  });

  it("retains the pasta's authored quantities at its default scale", () => {
    const text = print("spaghetti-carbonara-bacon");
    expect(text).toContain("Discard the unused water. Keep any reserved portions.");
    expect(text.indexOf("Cut 8 slices bacon")).toBeLessThan(text.indexOf("Drain the pasta"));
    expect(text).toContain("2½ oz Pecorino Romano");
    expect(text).toContain("3 eggs, 1 egg yolk");
    expect(text).toContain("3 cloves garlic");
  });
});

const tea = (id: string, product: string, qty: string) => ({
  id,
  kind: "use",
  product: productId("tea"),
  qty: "1 {mug}",
  measured: "after",
  select: { implementation: "make-tea" },
  bind: { sweet: { product: productId(product), qty } },
});

const drinks = buildLibrary([
  Bundle.parse({
    format: FORMAT,
    products: [
      { id: productId("sweetener"), slug: "sweetener", name: "sweetener" },
      { id: productId("sugar"), slug: "sugar", name: "brown sugar", is_a: [productId("sweetener")] },
      { id: productId("syrup"), slug: "syrup", name: "maple syrup", is_a: [productId("sweetener")] },
      { id: productId("tea"), slug: "tea", name: "tea" },
    ],
    implementations: [
      {
        id: "make-tea",
        name: "Sweet tea",
        produces: [{ port: "out", product: productId("tea") }],
        params: { mugs: { kind: "scale", default: "1 {mug}" } },
        nodes: [
          { id: "sweet", kind: "input", product: productId("sweetener"), open: true },
          {
            id: "stir",
            kind: "op",
            technique: techniqueId("stir"),
            text: "Stir {sweet} into the {vessel}.",
            in: ["sweet"],
          },
        ],
        outputs: { out: { from: "stir" } },
      },
      {
        id: "tea-pair",
        name: "Two teas",
        produces: [
          { port: "first", product: productId("tea") },
          { port: "second", product: productId("tea") },
        ],
        params: { pairs: { kind: "scale", default: "1 {pair}" } },
        nodes: [tea("first", "sugar", "5 g"), tea("second", "syrup", "8 g")],
        outputs: { first: { from: "first" }, second: { from: "second" } },
      },
    ],
  }),
]);

describe("parent-bound ingredients and vessels", () => {
  it("prints each instance with its own scaled ingredient and vessel", () => {
    const exp = expand(drinks, "tea-pair", {
      params: { pairs: "2 {pair}" },
    });

    expect(drinks.issues).toEqual([]);
    expect(exp.issues).toEqual([]);

    const text = renderPrint(exp, drinks, {
      vessels: new Map([
        ["first", "blue mug"],
        ["second", "white mug"],
      ]),
    });

    expect(text).toMatchInlineSnapshot(`
      "Two teas

      Ingredients

      Sweet tea (first)
      - 10 g brown sugar

      Sweet tea (second)
      - 16 g maple syrup

      Method
      1. Stir 10 g brown sugar into the blue mug.
      2. Stir 16 g maple syrup into the white mug."
    `);
  });

  it("keeps section headings without restarting step numbers", () => {
    const exp = expand(drinks, "tea-pair");
    const text = renderPrint(exp, drinks, {
      sections: new Set(["first", "second"]),
      vessels: new Map([
        ["first", "blue mug"],
        ["second", "white mug"],
      ]),
    });

    expect(text).toContain("Sweet tea (first)\n1. Stir 5 g brown sugar");
    expect(text).toContain("Sweet tea (second)\n2. Stir 8 g maple syrup");
  });

  it("keeps vessel bindings local to one render", () => {
    const exp = expand(drinks, "tea-pair");
    const before = renderPrint(exp, drinks);

    renderPrint(exp, drinks, {
      vessels: new Map([["first", "blue mug"]]),
    });

    expect(renderPrint(exp, drinks)).toBe(before);
  });
});

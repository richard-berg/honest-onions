import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  Implementation,
  MaturityLevel,
  type Implementation as RecipeImplementation,
  type Node,
  type Pin,
  cmp,
  implementationId,
  convertQuantity,
  displayQuantity,
  parseQuantity,
  parseStrictJson,
  quantityRatio,
  rat,
} from "@honestonions/recipe-schema";
import { allergens, buildLibrary, dependents, expand, graphIssues, storedOutput, upstream } from "../src/core/index.ts";
import { maturitySuggestions } from "../src/lint/index.ts";
import { lintImplementation } from "../src/lint/index.ts";
import { renderExpansion, renderImplementation } from "../src/render/index.ts";
import { panAreaScale, shoppingList } from "../src/scale/index.ts";
import { combineCooks } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const line = (exp: ReturnType<typeof expand>, product: string) =>
  shoppingList(exp)
    .lines.find((l) => l.product === productId(product))
    ?.totals.join(" + ");

describe("fixtures", () => {
  it("are structurally sound", () => {
    expect(lib.issues).toEqual([]);
    for (const impl of lib.implementations.values()) expect(graphIssues(impl)).toEqual([]);
  });

  it("uses only declared Product states in the current recipes", () => {
    // G13 is an authoring rule. Format 1.0 still reads older Versions with arbitrary keys.
    const dimensions = ["cut", "doneness", "method", "texture", "peak", "stage", "temp", "liquid", "treatment", "size"];
    for (const product of lib.products.values()) {
      for (const key of Object.keys(product.state ?? {})) expect(dimensions, product.id).toContain(key);
    }

    function check(item: { product?: string | undefined; state?: Record<string, string | string[]> | undefined }) {
      if (!item.state) return;
      const declarations = lib.products.get(item.product!)?.state;
      for (const [key, requirement] of Object.entries(item.state)) {
        const name = `${item.product}.${key}`;
        const values = declarations?.[key]?.values;
        expect(values, name).toBeDefined();
        for (const value of [requirement].flat()) {
          if (!value.startsWith("$")) expect(values, name).toContain(value);
        }
      }
    }

    for (const impl of lib.implementations.values()) {
      impl.produces.forEach(check);
      for (const node of impl.nodes) {
        if (node.kind === "input" || node.kind === "use") check(node);
        if (node.kind === "choice") {
          for (const option of Object.values(node.options)) {
            check(option);
            if ("inputs" in option) option.inputs?.forEach(check);
          }
        }
        if (node.kind === "op") {
          // Format 1.0 leaves local output ports open.
          for (const port of Object.values(node.out ?? {})) check(port);
        }
      }
    }
  });

  it("matches independently computed SHA-256 hashes before and after moving purchase specs out of state", () => {
    const prepared = lib.implementations.get("chocolate-pots-de-creme")!;
    expect(implementationId("recipe-graph/2.0", prepared)).toBe(
      "sha-256:abbbed8a9a26d87b9c203cc471f586acc48fa6900760c69e953bfec1e58870ab",
    );

    // Undo the explicit chopping step to verify both earlier fixture hashes too.
    const current = structuredClone(prepared);
    delete current.equipment!.board;
    delete current.equipment!.knife;
    current.nodes = current.nodes.filter((n) => n.id !== "chop_chocolate");
    for (const n of current.nodes) {
      if (n.kind === "choice" && n.id === "chocolate") n.prep = "chopped fine";
      if (n.kind === "op" && n.id === "stage") {
        n.in = ["chocolate"];
        n.text = "Put {chocolate} in the heatproof bowl and set the strainer over it.";
      }
    }
    expect(implementationId("recipe-graph/2.0", current)).toBe(
      "sha-256:f6f8527bf5e17de600b3123b403ff2b0c85b0b18ef3d36b3ff8545d9b4be9d3e",
    );

    // Restore exactly the two older choices so the original cross-implementation check stays live.
    const previous = structuredClone(current);
    for (const node of previous.nodes) {
      if (node.kind !== "choice") continue;
      if (node.id === "chocolate") {
        delete node.note;
        node.options["bittersweet-60"]!.state = { cacao: "60 %" };
        node.options["bittersweet-70"]!.state = { cacao: "70 %" };
      }
      if (node.id === "espresso") {
        delete node.note;
        node.options["brewed"]!.state = { strength: "strong" };
      }
    }
    expect(implementationId("recipe-graph/2.0", previous)).toBe(
      "sha-256:cd9dd6251d29ee88847a6d72eee07550e452646240487b4b49d1da6826c58592",
    );
  });
});

describe("pasta: data edges, no-wait storage, and interjections", () => {
  it("cooks the pasta in the water heat_water boiled, with the garlic interjected at the end of browning", () => {
    const impl = lib.implementations.get("spaghetti-carbonara-bacon")!;
    expect(graphIssues(impl)).toEqual([]);
    expect(impl.nodes.some((n) => n.kind === "op" && n.control?.length)).toBe(false);

    const exp = expand(lib, impl.id);
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.path === "cook_pasta")?.inputs.map((e) => e.from)).toContain("heat_water");
    expect(exp.nodes.find((n) => n.path === "mince_garlic")?.inputs.map((e) => e.from)).toEqual(["garlic"]);
    expect(
      exp.nodes.find((n) => n.path === "brown_bacon")?.inputs.find((e) => e.from === "mince_garlic")?.interject,
    ).toEqual({ before: "end", for: "~30 s" });
    expect(
      exp.nodes.find((n) => n.path === "whisk_base")?.inputs.find((e) => e.from === "strain_bacon.fat")?.qty,
    ).toEqual(parseQuantity("1 [tbs_us]"));
    // The fat the sauce doesn't take is a byproduct output; its amount isn't recorded, so it's "the rest".
    expect(renderExpansion(exp, lib)).toContain("fat: rendered bacon fat ← strain_bacon (the rest)");
    expect(renderExpansion(expand(lib, "menu-fall-dinner"), lib)).toMatch(/leftover_pie: .* \(left over: /);
  });

  it("drain, temper, and toss can't wait: their outputs keep 0 s", () => {
    const impl = lib.implementations.get("spaghetti-carbonara-bacon")!;
    for (const id of ["drain", "reserve_water", "temper_sauce"]) {
      expect(impl.nodes.find((n) => n.id === id)).toMatchObject({ kind: "op", storage: [{ max: "0 s" }] });
    }
  });

  it("control edges survive expansion (synthetic; the jollof fixture has the real ones)", () => {
    const op = (id: string, extra: object = {}) => ({
      id,
      kind: "op" as const,
      technique: techniqueId("x"),
      text: id,
      ...extra,
    });
    const sync: Implementation = {
      id: "sync",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      nodes: [
        op("rice"),
        op("chicken", { control: [{ type: "finish-together", with: "rice" }] }),
        op("oil"),
        op("onion", { control: [{ type: "start-when", from: "oil", offset: "2 min" }] }),
        op("plate", { in: ["rice", "chicken", "onion"] }),
      ],
      outputs: { out: { from: "plate" } },
    };
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [sync] }]);
    const exp = expand(l, "sync");
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.path === "chicken")?.control).toEqual([{ type: "finish-together", with: "rice" }]);
    expect(exp.nodes.find((n) => n.path === "onion")?.control).toEqual([
      { type: "start-when", from: "oil", offset: "2 min" },
    ]);
    expect(renderExpansion(exp, l)).toContain("⇢ starts 2 min after oil starts");
  });
});

describe("jollof: genuine control edges from a real source (#119)", () => {
  const jollof = lib.implementations.get("jollof-chicken-thighs")!;
  const op = (id: string) => jollof.nodes.find((n) => n.id === id)!;

  it("finishes the chicken with the rice, and starts the chicken when the rice goes in the oven", () => {
    expect(op("roast_chicken")).toMatchObject({ control: [{ type: "finish-together", with: "bake_rice" }] });
    expect(op("salt_chicken")).toMatchObject({
      control: [{ type: "start-when", from: "bake_rice", note: "while this is in the oven" }],
    });
    // "Once the sauce is done reducing" is the end of the simmer: a plain after, not a start-when.
    expect(op("toast_rice")).toMatchObject({ after: ["simmer_sauce"] });
    expect(op("toast_rice")).not.toHaveProperty("control");
    // Starting later doesn't stop two ops finishing together, so the lint accepts it.
    expect(lintImplementation(jollof, lib)).toEqual([]);

    const exp = expand(lib, jollof.id);
    expect(exp.nodes.find((n) => n.path === "roast_chicken")?.control).toEqual([
      { type: "finish-together", with: "bake_rice" },
    ]);
    expect(exp.nodes.find((n) => n.path === "salt_chicken")?.control).toEqual([
      { type: "start-when", from: "bake_rice", note: "while this is in the oven" },
    ]);
    const text = renderExpansion(exp, lib);
    expect(text).toContain('⇢ starts when bake_rice starts ("while this is in the oven")');
    expect(text).toContain("⇉ finishes together with bake_rice");
  });

  it("makes the spice mix (in parts) in one whole batch: 15 g for the sauce, a sprinkle for the chicken, the rest left over", () => {
    const exp = expand(lib, jollof.id);
    expect(exp.issues).toEqual([]);
    const sel = exp.selections.find((s) => s.at === "spice")!;
    expect(displayQuantity(sel.made!)).toBe("21½ parts");
    expect(displayQuantity(sel.surplus!)).toBe("about 146¼ g");
    const sauce = exp.nodes.find((n) => n.path === "toast_spices")!.inputs.find((e) => e.from === "spice/mix");
    const chicken = exp.nodes.find((n) => n.path === "baste_chicken")!.inputs.find((e) => e.from === "spice/mix");
    expect(sauce?.qty).toEqual(parseQuantity("15 g"));
    expect(chicken).toMatchObject({ qty: "remainder", asNeeded: true });
    expect(renderExpansion(exp, lib)).toContain("spice_mix: jollof spice mix ← spice/mix (left over: about 146¼ g)");
    // Not bought: the shopping list has the mix's spices, not the mix.
    expect(line(exp, "jollof-spice-mix")).toBeUndefined();
    expect(line(exp, "ginger-ground")).toBe("4 parts");
  });
});

describe("intermittent polling (#123, #124)", () => {
  const op = (id: string, attention: unknown, extra: object = {}) => ({
    id,
    kind: "op",
    technique: techniqueId("x"),
    text: id,
    time: { attention },
    ...extra,
  });
  const impl = (nodes: object[], outputs: object = { out: { from: (nodes.at(-1) as { id: string }).id } }) =>
    Implementation.parse({
      id: "polling",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      nodes,
      outputs,
    });

  it("renders the fixtures' check interval and count on cards", () => {
    const card = (id: string) => renderImplementation(lib.implementations.get(id)!, lib);
    expect(card("spaghetti-carbonara-bacon")).toContain("; intermittent: check every 1 min]");
    expect(card("biscuits-flaky-buttermilk")).toContain("; intermittent: check once]");
    expect(card("rhubarb-fool")).toContain("; intermittent: check 2–3 times]");
  });

  it("accepts poll_cost and renders it; there is no load field", () => {
    const ok = impl([
      op("stir", { class: "intermittent", poll_every: "2 min", poll_cost: "15 s" }),
      op("taste", { class: "intermittent", poll_cost: "~10 s" }, { in: ["stir"] }),
    ]);
    expect(graphIssues(ok)).toEqual([]);
    const card = renderImplementation(ok, lib);
    expect(card).toContain("[intermittent: check every 2 min, 15 sec each]");
    expect(card).toContain("[intermittent: about 10 sec per check]");
    expect(() => impl([op("stir", { class: "intermittent", load: "40 %" })])).toThrow();
  });

  it("checks polling fields: intermittent only, interval or count, and dimensions", () => {
    const bad = impl(
      [
        op("chop", { class: "active", poll_cost: "15 s" }),
        op("both", { class: "intermittent", polls: "2", poll_every: "1 min" }),
        op("count", { class: "intermittent", polls: "2 min", poll_cost: "3" }),
        op("every", { class: "intermittent", poll_every: "1 [cup_us]" }),
        op("cool", "passive", {
          storage: [
            {
              condition: "fridge",
              max: "2 d",
              exit: {
                technique: techniqueId("warm"),
                text: "warm",
                time: { attention: { class: "passive", polls: "1" } },
              },
            },
          ],
        }),
      ],
      {
        out: {
          from: "cool",
          storage: [
            {
              condition: "fridge",
              enter: {
                technique: techniqueId("chill"),
                text: "chill",
                time: { attention: { class: "active", poll_every: "5 min" } },
              },
            },
          ],
        },
      },
    );
    expect(graphIssues(bad)).toEqual([
      "polling/chop: poll_cost: only intermittent steps poll (this one is active)",
      "polling/both: polls and poll_every are exclusive",
      "polling/count: polls 2 min is not a count",
      "polling/count: poll_cost 3 is not a duration",
      "polling/every: poll_every 1 [cup_us] is not a duration",
      "polling/cool: storage fridge exit: polls: only intermittent steps poll (this one is passive)",
      "polling: output out storage fridge enter: poll_every: only intermittent steps poll (this one is active)",
    ]);
  });
});

describe("marinade and batch-searing fixture", () => {
  it("splits the marinade: a clean 50 % dresses the salad, the rest marinates the steak", () => {
    const salad = lib.implementations.get("thai-flank-steak-herb-salad")!;
    expect(salad.produces.map((p) => p.port)).toEqual(["salad"]);
    const node = (id: string) => salad.nodes.find((n) => n.id === id)!;
    expect(node("reserve_marinade")).toMatchObject({ kind: "op", in: [{ from: "mix_marinade", qty: "50 %" }] });
    expect(node("add_oil")).toMatchObject({ in: [{ from: "mix_marinade", qty: "remainder" }, "oil"] });
    expect(node("toss")).toMatchObject({ in: expect.arrayContaining(["reserve_marinade"]) });
    expect(Object.keys((node("marinate") as { out: object }).out)).toEqual(["steak", "spent"]);
    expect(node("discard_marinade")).toMatchObject({ kind: "discard", in: ["marinate.spent"] });

    const exp = expand(lib, salad.id, { params: { doneness: "medium" } });
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.path === "finish_cool_side")?.state).toMatchObject({ doneness: "medium" });
    expect(renderImplementation(salad, lib)).toContain("until 125 °F for medium-rare or 135 °F for medium");

    // A share is a fraction of whatever the source makes: it doesn't scale with the recipe.
    const twice = expand(lib, salad.id, { params: { servings: "12 {serving}" } });
    expect(twice.nodes.find((n) => n.path === "reserve_marinade")?.inputs).toEqual([
      { from: "mix_marinade", qty: parseQuantity("50 %") },
    ]);
  });

  it("renders the batch duration rate and splits the bacon fat by edges, keeping the rest as an output", () => {
    const chili = lib.implementations.get("chili-con-carne-batched")!;
    expect(renderImplementation(chili, lib)).toContain("batch about 5 min per ¾–⅞ lb");
    const fat = chili.nodes
      .flatMap((n) => ("in" in n ? (n.in ?? []) : []))
      .filter((i) => typeof i !== "string" && i.from === "fry_bacon.fat");
    expect(fat.map((i) => typeof i !== "string" && i.qty)).toEqual(["2 [tsp_us]", "2 [tsp_us]", "3 [tbs_us]"]);
    expect(chili.outputs["fat"]).toMatchObject({ from: "fry_bacon.fat" });

    const exp = expand(lib, chili.id, { params: { servings: "12 {serving}" }, choose: { thickener: "cornstarch" } });
    expect(exp.issues).toEqual([]);
    expect(line(exp, "cornstarch")).toBe("6 tbsp");
    expect(line(exp, "masa-harina")).toBeUndefined();
    expect(line(exp, "onion-yellow")).toBe("2 medium-onions");
  });

  it("measures the onion as the source does (1 medium, before mincing) and warns that its 'about 1 cup' disagrees with FDC", () => {
    const chili = lib.implementations.get("chili-con-carne-batched")!;
    expect(chili.nodes.find((n) => n.id === "onion")).toMatchObject({
      kind: "input",
      qty: "1 {medium-onion}",
      measured: "before",
      equivalent: { qty: "~1 [cup_us]", measured: "after" },
    });
    expect(chili.nodes.find((n) => n.id === "mince_onion")).toMatchObject({
      kind: "op",
      in: ["onion"],
      technique: techniqueId("mince"),
    });
    const converted = convertQuantity(
      parseQuantity("1 {medium-onion}"),
      parseQuantity("1 [cup_us]"),
      lib.products.get(productId("onion-yellow"))!.conversions!,
    )!;
    expect(displayQuantity(converted)).toBe("about ⅔ cup");
    expect(lintImplementation(chili, lib).filter((s) => s.rule === "equivalent-mismatch")).toEqual([
      {
        rule: "equivalent-mismatch",
        severity: "warning",
        at: "chili-con-carne-batched/onion",
        message: expect.stringContaining("(the source is +45%)"),
      },
    ]);
  });
});

describe("baking pan-area scaling", () => {
  const roundPans = (impl: RecipeImplementation, id: string) => {
    const equipment = impl.equipment?.[id];
    if (
      !equipment ||
      equipment.shape !== "round" ||
      typeof equipment.count !== "string" ||
      typeof equipment.diameter !== "string"
    ) {
      throw new Error(`${impl.id}/${id} does not declare round-pan geometry`);
    }
    return { shape: "round" as const, count: equipment.count, diameter: equipment.diameter };
  };

  it("uses total round-pan area for the cake scale and warns when the full batch is too deep", () => {
    const cake = lib.implementations.get("devils-food-cake-bravetart")!;
    const source = roundPans(cake, "cake_pans");
    expect(source).toMatchObject({ count: "3", diameter: "8 [in_i]" });

    const target = { shape: "round" as const, count: "2", diameter: "9 [in_i]" };
    const fullBatch = panAreaScale(source, target, "1");
    // Exact inside; a cook never sees "27/32".
    expect(fullBatch.factor).toEqual(rat(27, 32));
    expect(fullBatch.suggestion).toBe("scale the batter down about 15% for 2 9-inch round pans");
    expect(fullBatch.warning).toContain("batter depth will change and bake time needs reassessment");
    expect(fullBatch.warning).toContain("The selected pans are kept");
    expect(fullBatch.warning).not.toMatch(/\d+\/\d+/);

    const areaScaledBatch = panAreaScale(source, target, "27/32");
    expect(areaScaledBatch.factor).toEqual(rat(27, 32));
    expect(areaScaledBatch.warning).toBeUndefined();
  });

  describe("L0 raw imports", () => {
    const raw = lib.implementations.get("biscuits-flaky-buttermilk-l0")!;

    it("validates explicit maturity levels and requires raw ingredients plus an ordered op chain at L0", () => {
      expect(MaturityLevel.options).toEqual(["L0", "L1", "L2", "L3"]);
      expect(Implementation.safeParse({ ...raw, raw_ingredients: [] }).success).toBe(false);
      expect(
        Implementation.safeParse({
          ...raw,
          nodes: raw.nodes.map((node, index) => (index === 1 && node.kind === "op" ? { ...node, after: [] } : node)),
        }).success,
      ).toBe(false);
    });

    it("renders the paraphrased raw lines and offers L1 and L2 maturity suggestions", () => {
      const card = renderImplementation(raw, lib);
      expect(card).toContain("maturity: L0");
      expect(card).toContain("raw ingredient lines:");
      expect(card).toContain("3 US cups all-purpose flour; higher-protein flour preferred");
      expect(maturitySuggestions(raw)).toEqual([
        {
          rule: "maturity-l1",
          at: raw.id,
          suggest: "Parse the 8 raw ingredient lines into quantities, units, and resolved Products.",
        },
        {
          rule: "maturity-l2",
          at: raw.id,
          suggest: "Add ingredient-to-operation edges, time models, and equipment.",
        },
      ]);
    });

    it("refuses L0 expansion and produces no scaled ingredients or shopping-list lines", () => {
      const exp = expand(lib, raw.id, { params: { biscuits: "18 {biscuit}" } });
      expect(exp.nodes).toEqual([]);
      expect(exp.issues).toEqual([
        "biscuits-flaky-buttermilk-l0: L0 raw imports cannot be expanded or scaled; parse ingredients to reach L1 first",
      ]);
      expect(shoppingList(exp, lib).lines).toEqual([]);
    });
  });

  it("flags a double cornbread batch in the unchanged 10-inch skillet", () => {
    const cornbread = lib.implementations.get("cornbread-brown-butter")!;
    const warning = panAreaScale(
      roundPans(cornbread, "skillet"),
      { shape: "round", count: "1", diameter: "10 [in_i]" },
      "2",
    ).warning;
    expect(warning).toContain("the batter scale (×2) doesn't match 1 10-inch round pan (they'd want ×1)");
  });

  it("rejects malformed or dimensionally incomparable pan geometry", () => {
    expect(() =>
      panAreaScale(
        { shape: "round", count: "0", diameter: "8 [in_i]" },
        { shape: "round", count: "1", diameter: "9 [in_i]" },
        "1",
      ),
    ).toThrow("pan count must be a positive integer");
    expect(() =>
      panAreaScale(
        { shape: "round", count: "1", diameter: "8 [in_i]" },
        { shape: "round", count: "1", diameter: "1 [cup_us]" },
        "1",
      ),
    ).toThrow("pan diameters must be positive and comparable");
  });
});

describe("whipped-cream composition", () => {
  it("pots de crème: the pinned mixer, binds sweetener and flavoring, sums the cream", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]).toMatchObject({ impl: "whipped-cream-electric-mixer", override: false, problems: [] });
    expect(line(exp, "heavy-cream")).toBe("2 cups");
    expect(line(exp, "sugar-granulated")).toBe("6 tbsp (need 5⅔)");
    expect(line(exp, "vanilla-extract")).toBe("2 tbsp (need about 1⅛)");
    expect(line(exp, "cocoa-powder")).toBeUndefined();
    const order = exp.nodes.map((n) => n.path);
    expect(order.indexOf("cream/high")).toBeGreaterThan(order.indexOf("temper"));
  });

  it("irish coffee x1: pinned by hand, the only method that works for 1 fl oz", () => {
    const exp = expand(lib, "irish-coffee");
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]!.impl).toBe("whipped-cream-by-hand");
    expect(exp.nodes.find((n) => n.path === "cream/chill")).toBeUndefined();
  });

  it("scaling a pinned Implementation outside its range is an issue, not a silent switch", () => {
    const exp = expand(lib, "chocolate-pots-de-creme", { params: { servings: "1 {serving}" } });
    expect(exp.selections[0]!.impl).toBe("whipped-cream-electric-mixer");
    expect(exp.issues).toEqual([
      "cream: whipped-cream-electric-mixer: 1/16 [cup_us] is below its min 1/2 [cup_us]",
      "cream/medium: whipped-cream-pourable: 1/16 [cup_us] is below its min 1/2 [cup_us]",
    ]);
  });

  it("a range applies to what is made, after the child's whole-batch step rounds the demand up (#126)", () => {
    const terrine: Implementation = {
      id: "terrine-x",
      produces: [{ port: "out", product: productId("terrine-x"), qty: "1 {terrine}" }],
      params: { terrines: { kind: "scale", default: "1 {terrine}", step: "1 {terrine}" } },
      applies: { terrines: { min: "1 {terrine}", max: "2 {terrine}" } },
      nodes: [{ id: "fat", kind: "input", product: productId("butter-unsalted"), qty: "300 g" }],
      outputs: { out: { from: "fat" } },
    };
    const plate = (id: string, qty: string): Implementation => ({
      id,
      produces: [{ port: "out", product: productId("terrine-x") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        {
          id: "t",
          kind: "use",
          product: productId("terrine-x"),
          qty,
          measured: "after",
          select: { implementation: "terrine-x" },
        },
      ],
      outputs: { out: { from: "t" } },
    });
    const l = buildLibrary([
      ...bundles,
      {
        format: "recipe-graph/2.0",
        products: [{ id: productId("terrine-x"), slug: "terrine-x", name: "terrine" }],
        implementations: [terrine, plate("small", "1/4 {terrine}"), plate("big", "5/2 {terrine}")],
      },
    ]);
    // A quarter terrine makes one whole terrine, which is within the range.
    expect(expand(l, "small").issues).toEqual([]);
    expect(expand(l, "big").issues).toEqual([
      "t: terrine-x: 5/2 {terrine} (makes 3 {terrine}) is above its max 2 {terrine}",
    ]);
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
    expect(
      dependents(lib, productId("whipped-cream"))
        .map((d) => d.impl)
        .sort(),
    ).toEqual([
      "chocolate-pots-de-creme",
      "irish-coffee",
      "menu-fall-dinner",
      "peanut-butter-pie",
      "rhubarb-fool",
      "risotto-perfect",
      "whipped-cream-electric-mixer",
    ]);
  });
});

describe("buttermilk composition", () => {
  const qtyAt = (exp: ReturnType<typeof expand>, path: string) =>
    displayQuantity(exp.nodes.find((n) => n.path === path)!.qty!);

  it("every use is pinned to what its source implies, and measured after the transform", () => {
    const parents = dependents(lib, productId("buttermilk"))
      .filter((d) => d.via.length === 1)
      .map((d) => d.impl)
      .sort();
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
      buildLibrary([
        ...bundles,
        { format: "recipe-graph/2.0", implementations: [{ ...repin(select), id: "pots-repinned" }] },
      ]).issues;
    expect(issuesFor({ implementation: "any" })).toEqual(["pots-repinned/cream: unknown implementation any"]);
    expect(issuesFor({ implementation: "buttermilk-from-powder" })).toEqual([
      "pots-repinned/cream: buttermilk-from-powder does not produce whipped-cream",
    ]);
    // The pots measure raw cream; a bought Product can only be measured as bought.
    expect(issuesFor({ buy: {} })).toEqual([
      "pots-repinned/cream: a bought Product is measured as bought (measured: after)",
    ]);
  });

  it("a version lock must match the pinned recipe's content hash", () => {
    const mixer = implementationId("recipe-graph/2.0", lib.implementations.get("whipped-cream-electric-mixer")!);
    const pots = lib.implementations.get("chocolate-pots-de-creme")!;
    const lock = (version: string) => ({
      ...pots,
      id: "pots-locked",
      nodes: pots.nodes.map((n) =>
        n.kind === "use" ? { ...n, select: { implementation: "whipped-cream-electric-mixer", version } } : n,
      ),
    });
    const issuesFor = (version: string) =>
      buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [lock(version)] }]).issues;
    expect(issuesFor(mixer)).toEqual([]);
    const stale = "sha-256:" + "0".repeat(64);
    expect(issuesFor(stale)).toEqual([
      `pots-locked/cream: locked to ${stale} but whipped-cream-electric-mixer is ${mixer}`,
    ]);
  });

  it("same dimension: the soup's 1½ cups scale the powder exactly", () => {
    const exp = expand(lib, "soup-roasted-broccoli-buttermilk", {
      select: { [productId("buttermilk")]: "buttermilk-from-powder" },
    });
    expect(qtyAt(exp, "buttermilk/powder")).toBe("⅜ cup");
    expect(line(exp, "buttermilk-powder")).toBe("1 cup (need ⅜)");
  });

  it("mass demand converts through the Product's density and is marked approximate", () => {
    const exp = expand(lib, "cornbread-brown-butter");
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("4 oz");
    expect(qtyAt(exp, "buttermilk/water")).toBe("about ½ cup");
    expect(qtyAt(exp, "buttermilk/powder")).toBe("about ⅛ cup");
    const waffles = expand(lib, "waffles-whole-wheat-blender", {
      select: { [productId("buttermilk")]: "buttermilk-from-powder" },
    });
    expect(line(waffles, "buttermilk-powder")).toBe("1 cup (need about ⅝)");
  });

  it("a buy pin keeps the parent's units, and a what-if can switch between buying and making", () => {
    const exp = expand(lib, "waffles-whole-wheat-blender");
    expect(line(exp, "buttermilk")).toBe("575 g");
    expect(line(exp, "buttermilk-powder")).toBeUndefined();
    const blend = exp.nodes.find((n) => n.path === "blend")!;
    expect(blend.inputs[0]).toMatchObject({ from: "buttermilk" });
    const bought = expand(lib, "cornbread-brown-butter", { select: { [productId("buttermilk")]: "buy" } });
    expect(bought.selections[0]).toMatchObject({ impl: "buy", override: true });
    expect(line(bought, "buttermilk")).toBe("4 oz");
  });

  it("allergens are derived from bought leaves, never claimed absent", () => {
    const of = (id: string, opts = {}) => Object.fromEntries(allergens(expand(lib, id, opts), lib));
    expect(of("pancakes-dairy-free")).toEqual({ egg: [productId("egg")], "tree-nut": [productId("nut-milk")] });
    expect(of("biscuits-flaky-buttermilk")).toEqual({
      dairy: [productId("butter-unsalted"), productId("buttermilk")].sort(),
      gluten: [productId("flour-all-purpose")],
      wheat: [productId("flour-all-purpose")],
    });
    expect(of("cornbread-brown-butter").dairy).toEqual(
      [productId("butter-unsalted"), productId("buttermilk-powder"), productId("sour-cream")].sort(),
    );
  });

  it("powder can't stand in for buttermilk: the powder-based pancakes don't depend on buttermilk", () => {
    expect(dependents(lib, productId("buttermilk")).map((d) => d.impl)).not.toContain("pancakes-light-fluffy");
  });

  it("a make-ahead mix is a sub-recipe measured in batches", () => {
    const exp = expand(lib, "pancakes-light-fluffy", { params: { pancakes: "16 {pancake}" } });
    expect(exp.selections[0]).toMatchObject({ product: productId("pancake-mix-dry"), impl: "pancake-mix-basic" });
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("2 batches");
    expect(line(exp, "buttermilk-powder")).toBe("6 tbsp");
    expect(qtyAt(exp, "water")).toBe("1½ cups");
  });

  it("optional inputs drop out of the shopping list", () => {
    const list = shoppingList(expand(lib, "cornbread-brown-butter"));
    expect(list.lines.find((l) => l.product === productId("honey"))).toBeUndefined();
    expect(list.lines.find((l) => l.product === productId("butter-unsalted"))?.totals).toEqual(["7 tbsp"]);
  });
});

describe("pie-dough composition", () => {
  const edgeInto = (exp: ReturnType<typeof expand>, path: string) => exp.nodes.find((n) => n.path === path)!.inputs;

  it("a double crust takes both pieces of one batch through one use", () => {
    const exp = expand(lib, "apple-pie-gooey");
    expect(exp.issues).toEqual([]);
    const sel = exp.selections[0]!;
    expect(sel).toMatchObject({ product: productId("pie-dough"), impl: "pie-dough-easy", override: false });
    expect(displayQuantity(sel.demand)).toBe("2 crusts");
    expect(edgeInto(exp, "roll_bottom")).toEqual([
      { from: "dough/chill", qty: { terms: [{ approx: false, lo: { n: 1n, d: 1n }, unit: "{crust}" }] } },
    ]);
    expect(edgeInto(exp, "roll_top")).toEqual([{ from: "dough/chill", qty: "remainder" }]);
    expect(line(exp, "butter-unsalted")).toBe("3 sticks (need 2½)");
    // Apple-Pecan's single crust is half a batch: 1¼ cups flour, plus 2 tbsp in the filling.
    expect(line(expand(lib, "apple-pie-pecan-bourbon-caramel"), "flour-all-purpose")).toBe("2 cups (need 1⅜)");
  });

  it("Product units survive a what-if re-pin: the gluten-free dough is asked for the same 2 crusts", () => {
    const exp = expand(lib, "apple-pie-gooey", { select: { [productId("pie-dough")]: "pie-dough-gluten-free" } });
    expect(exp.issues).toEqual([]);
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("2 crusts");
    expect(line(exp, "white-rice-flour")).toBe("4 oz");
    expect(Object.keys(Object.fromEntries(allergens(exp, lib)))).toEqual(["dairy", "egg"]);
    expect(Object.keys(Object.fromEntries(allergens(expand(lib, "apple-pie-gooey"), lib)))).toEqual([
      "dairy",
      "egg",
      "gluten",
      "wheat",
    ]);
  });

  it("scaling in whole pies scales the dough in crusts", () => {
    const exp = expand(lib, "apple-pie-gooey", { params: { pies: "2 {pie}" } });
    expect(displayQuantity(exp.selections[0]!.demand)).toBe("4 crusts");
    expect(line(exp, "butter-unsalted")).toBe("5 sticks");
  });

  it("three levels: a crumb-crust pie re-pinned to the blind-baked shell pulls half the flaky dough", () => {
    const exp = expand(lib, "lemon-chiffon-pie", {
      select: { [productId("pie-shell-baked")]: "pie-shell-blind-baked" },
    });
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

  it("the topping adds cream and sugar only when selected", () => {
    const exp = expand(lib, "lemon-chiffon-pie");
    expect(exp.selections.map((s) => s.product)).toEqual([productId("pie-shell-baked")]);
    expect(line(exp, "whipped-cream")).toBeUndefined();
    expect(edgeInto(exp, "serve").map((e) => e.from)).toEqual(["set"]);
    const all = expand(lib, "lemon-chiffon-pie", { choose: { topping: "include" } });
    expect(line(all, "whipped-cream")).toBe("2 cups");
    expect(edgeInto(all, "serve").map((e) => e.from)).toEqual(["set", "sweeten_cream"]);
  });

  it.each([
    ["peanut-butter-pie", "chocolate", "chop_chocolate", "melt"],
    ["devils-food-cake-bravetart", "crumbs", "grind_crumbs", "coat_crumbs"],
    ["risotto-perfect", "herbs", "chop_herbs", "season"],
  ] as const)("keeps optional prep off the default %s timeline", (id, input, prep, consumer) => {
    const omitted = expand(lib, id);
    expect(omitted.nodes.some((n) => n.path === prep)).toBe(false);
    const included = expand(lib, id, {
      choose: { [input === "chocolate" ? "topping" : input === "herbs" ? "herb_finish" : "coating"]: "include" },
    });
    const draws = (path: string) => included.nodes.find((n) => n.path === path)?.inputs.map((e) => e.from);
    expect(draws(prep)).toEqual([input]);
    expect(draws(consumer)).toContain(prep);
  });

  it("a choice option with several inputs swaps the crust's flour", () => {
    const gf = expand(lib, "peanut-butter-pie", { choose: { "shell/flour": "gf-blend" } });
    expect(line(gf, "xanthan-gum")).toBe("1 tsp (need ⅛)");
    expect(Object.fromEntries(allergens(gf, lib)).gluten).toBeUndefined();
    expect(Object.fromEntries(allergens(expand(lib, "peanut-butter-pie"), lib)).gluten).toEqual([
      productId("flour-all-purpose"),
    ]);
  });

  it("reverse dependencies follow pins, not just Products", () => {
    const deps = Object.fromEntries(dependents(lib, productId("pie-dough")).map((d) => [d.impl, d.pin]));
    expect(deps).toEqual({
      "apple-pie-gooey": "pie-dough-easy",
      "apple-pie-pecan-bourbon-caramel": "pie-dough-easy",
      "menu-fall-dinner": "pie-dough-easy",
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
    const issues = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [loose] }]).issues;
    expect(issues).toEqual(["gooey-loose/dough: hold 3 d loosens pie-dough's 2 d"]);
  });
});

describe("stock composition", () => {
  const leaf = (exp: ReturnType<typeof expand>, path: string) =>
    displayQuantity(exp.nodes.find((n) => n.path === path)!.qty!);
  const decided = (exp: ReturnType<typeof expand>, path: string) => exp.decisions.find((d) => d.path === path);
  const withImpls = (...implementations: Implementation[]) =>
    buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations }]);

  it("a choice option can be a pinned use: the demi-glace makes 1300 g of brown beef stock by default", () => {
    const exp = expand(lib, "demi-glace-beef");
    expect(exp.issues).toEqual([]);
    expect(exp.selections.map((s) => [s.at, s.option, s.impl, displayQuantity(s.demand)])).toEqual([
      ["stock", "homemade", "stock-beef-brown-pressure-cooked", "1300 g"],
    ]);
    expect(decided(exp, "stock")).toEqual({
      path: "stock",
      impl: "demi-glace-beef",
      options: ["homemade", "bought"],
      option: "homemade",
      by: "default",
    });
    expect(line(exp, "beef-ground")).toBe("390 g");
    expect(line(exp, "stock-beef")).toBeUndefined();
    expect(exp.nodes.find((n) => n.path === "reduce")!.inputs.map((e) => e.from)).toEqual([
      "reduce_wine",
      "stock/strain.stock",
    ]);
  });

  it("the cook can pick the other option: buy the stock in its own units", () => {
    const exp = expand(lib, "demi-glace-beef", { choose: { stock: "bought" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections[0]).toMatchObject({ option: "bought", impl: "buy" });
    expect(decided(exp, "stock")).toMatchObject({ option: "bought", by: "cook" });
    expect(shoppingList(exp).lines.find((l) => l.product === productId("stock-beef"))!.parts).toEqual([
      { path: "stock", qty: displayQuantity(parseQuantity("13/10 L")) },
    ]);
    expect(line(exp, "beef-ground")).toBeUndefined();
  });

  it("the corrected options agree through stock's density, within 2 percent", () => {
    const bought = convertQuantity(
      parseQuantity("13/10 L"),
      parseQuantity("1 g"),
      lib.products.get(productId("stock-beef"))!.conversions!,
    )!;
    expect(displayQuantity(bought)).toBe("about 1318¾ g");
    expect(cmp(quantityRatio(bought, parseQuantity("1300 g"))!, rat(102, 100))).toBe(-1);
  });

  it("a homemade pick converts the parent's quarts into ChefSteps grams through the parent Product's density", () => {
    const exp = expand(lib, "soup-roasted-broccoli-buttermilk", { choose: { stock: "chicken-homemade" } });
    expect(exp.issues).toEqual([]);
    expect(exp.selections.find((s) => s.at === "stock")).toMatchObject({
      option: "chicken-homemade",
      impl: "stock-chicken-brown-pressure-cooked",
      override: false,
    });
    expect(leaf(exp, "stock/bones")).toBe("about 1 kg");
    expect(leaf(exp, "stock/onion")).toBe("about 336 g");
    expect(line(exp, "stock-chicken-low-sodium")).toBeUndefined();
  });

  it("a subtype serves a use of its parent Product, never the reverse", () => {
    const bourbon = lib.implementations.get("chicken-breasts-bourbon-mustard")!;
    const strict = {
      ...bourbon,
      id: "bourbon-strict",
      nodes: bourbon.nodes.map((n) =>
        n.kind === "choice"
          ? {
              ...n,
              options: {
                ...n.options,
                homemade: {
                  product: productId("stock-chicken-low-sodium"),
                  qty: "3/4 [cup_us]",
                  measured: "after" as const,
                  select: { implementation: "stock-chicken-brown-pressure-cooked" },
                },
              },
            }
          : n,
      ),
    };
    expect(withImpls(strict).issues).toEqual([
      "bourbon-strict/stock:homemade: stock-chicken-brown-pressure-cooked does not produce stock-chicken-low-sodium",
    ]);
    const exp = expand(lib, "french-onion-soup", {
      select: { [productId("stock-beef")]: "stock-beef-brown-pressure-cooked" },
    });
    expect(exp.issues).toEqual([]);
    expect(exp.selections.map((s) => [s.at, s.impl])).toEqual([
      ["chicken_broth", "buy"],
      ["beef_broth", "stock-beef-brown-pressure-cooked"],
    ]);
    expect(leaf(exp, "beef_broth/ground_beef")).toBe("about 144 g");
  });

  it("choices between uses: vegetable for chicken, or broth for wine", () => {
    const veg = expand(lib, "risotto-corn-pressure-cooker", { choose: { stock: "vegetable-bought" } });
    expect(line(veg, "stock-vegetable-low-sodium")).toBe("4 cups (need 3½)");
    expect(line(veg, "stock-chicken-low-sodium")).toBeUndefined();
    const broth = expand(lib, "risotto-perfect", { choose: { wine: "broth" } });
    expect(line(broth, "stock-chicken-low-sodium")).toBe("2 qt (need 1¼)");
    expect(line(broth, "wine-white-dry")).toBeUndefined();
  });

  it("saved preferences pick only among offered options, and are recorded as such", () => {
    const prefs = { pins: { [productId("stock-chicken")]: "stock-chicken-brown-pressure-cooked" } };
    for (const id of [
      "soup-roasted-broccoli-buttermilk",
      "risotto-corn-pressure-cooker",
      "chicken-breasts-bourbon-mustard",
    ]) {
      expect(decided(expand(lib, id, { prefs }), "stock")).toMatchObject({
        option: expect.stringMatching(/homemade/),
        by: "preference",
      });
    }
    // The butternut risotto offers no chicken stock, so its default stands.
    expect(decided(expand(lib, "risotto-butternut-pressure-cooker", { prefs }), "stock")).toMatchObject({
      option: "bought",
      by: "default",
    });
    // A per-recipe preference; the cook's pick still wins.
    const byRecipe = { choices: { "demi-glace-beef/stock": "bought", "demi-glace-beef/msg": "include" } };
    const demi = expand(lib, "demi-glace-beef", { prefs: byRecipe });
    expect([decided(demi, "stock"), decided(demi, "msg")]).toMatchObject([
      { option: "bought", by: "preference" },
      { option: "include", by: "preference" },
    ]);
    expect(line(demi, "msg")).toBe("1 g");
    expect(
      decided(expand(lib, "demi-glace-beef", { prefs: byRecipe, choose: { stock: "homemade" } }), "stock"),
    ).toMatchObject({ option: "homemade", by: "cook" });
  });

  it("when preferences match several options, the default stands and the cook is asked", () => {
    const prefs = {
      pins: { [productId("stock-chicken-low-sodium")]: "buy", [productId("stock-vegetable-low-sodium")]: "buy" },
    };
    expect(decided(expand(lib, "risotto-corn-pressure-cooker", { prefs }), "stock")).toMatchObject({
      option: "chicken-bought",
      by: "default",
      ambiguous: true,
    });
  });

  it("a parent recipe can fix a child's choice; the library checks it, and a cook's conflicting pick is reported", () => {
    const poutine: Implementation = {
      id: "demi-on-fries",
      produces: [{ port: "out", product: productId("demi-glace-beef") }],
      params: { demi: { kind: "scale", default: "225 g" } },
      nodes: [
        {
          id: "demi",
          kind: "use",
          product: productId("demi-glace-beef"),
          qty: "$demi",
          measured: "after",
          select: { implementation: "demi-glace-beef" },
          choose: { stock: "bought", glucose: "include" },
        },
      ],
      outputs: { out: { from: "demi" } },
    };
    const l = withImpls(poutine);
    expect(l.issues).toEqual([]);
    const exp = expand(l, "demi-on-fries");
    expect([decided(exp, "demi/stock"), decided(exp, "demi/glucose")]).toMatchObject([
      { option: "bought", by: "parent" },
      { option: "include", by: "parent" },
    ]);
    expect(expand(l, "demi-on-fries", { choose: { "demi/stock": "homemade" } }).issues).toEqual([
      "demi/stock: the parent recipe fixed bought; the cook's homemade is ignored",
    ]);
    const bad = { ...poutine, id: "demi-bad", nodes: [{ ...poutine.nodes[0]!, choose: { stock: "carton" } } as Node] };
    expect(withImpls(bad).issues).toEqual([
      "demi-bad/demi: choose stock=carton doesn't match a choice in demi-glace-beef",
    ]);
  });

  it("an output's own conversion facts win over the Product's", () => {
    const brown = lib.implementations.get("stock-chicken-brown-pressure-cooked")!;
    const dense = {
      ...brown,
      id: "brown-dense",
      outputs: { out: { ...brown.outputs["out"]!, conversions: [{ qty: "1 [cup_us]", equals: "250 g" }] } },
    };
    const soup = lib.implementations.get("soup-roasted-broccoli-buttermilk")!;
    const repinned = {
      ...soup,
      id: "soup-dense",
      nodes: soup.nodes.map((n) =>
        n.kind === "choice" && n.id === "stock"
          ? {
              ...n,
              options: {
                only: {
                  product: productId("stock-chicken"),
                  qty: "3/2 [qt_us]",
                  measured: "after" as const,
                  select: { implementation: "brown-dense" },
                },
              },
              default: "only",
            }
          : n,
      ),
    };
    const exp = expand(withImpls(dense, repinned), "soup-dense");
    expect(exp.issues).toEqual([]);
    expect(displayQuantity(exp.selections.find((s) => s.at === "stock")!.demand)).toBe("1½ qt");
    expect(leaf(exp, "stock/water")).toBe("about 1½ kg");
    // 6 cups at 250 g is 1500 g: half the batch, so the 2.2 kg of bones becomes 1.1 kg.
    expect(leaf(exp, "stock/bones")).toBe("about 1⅛ kg");
  });

  it("storage is per condition: an output may tighten the Product's limit for the same condition only", () => {
    const easy = lib.implementations.get("pie-dough-easy")!;
    const withStorage = (storage: NonNullable<Implementation["outputs"][string]["storage"]>) => ({
      ...easy,
      id: "easy-stored",
      outputs: { out: { ...easy.outputs["out"]!, storage } },
    });
    expect(withImpls(withStorage([{ condition: "fridge, wrapped", max: "3 d" }])).issues).toEqual([
      "easy-stored output out: storage 3 d loosens pie-dough's 2 d",
    ]);
    expect(
      withImpls(
        withStorage([
          { condition: "fridge, wrapped", max: "2 d" },
          { condition: "freezer", max: "3 mo" },
        ]),
      ).issues,
    ).toEqual([]);
  });

  it("the library checks pins on choice options too", () => {
    const demi = lib.implementations.get("demi-glace-beef")!;
    const repinned = {
      ...demi,
      id: "demi-repinned",
      nodes: demi.nodes.map((n) =>
        n.kind === "choice" && n.id === "stock"
          ? {
              ...n,
              options: {
                ...n.options,
                homemade: {
                  product: productId("stock-beef"),
                  qty: "1300 g",
                  measured: "after" as const,
                  select: { implementation: "stock-chicken-brown-pressure-cooked" },
                },
              },
            }
          : n,
      ),
    };
    expect(withImpls(repinned).issues).toEqual([
      "demi-repinned/stock:homemade: stock-chicken-brown-pressure-cooked does not produce stock-beef",
    ]);
  });

  it("reverse dependencies see choice options and follow their pins", () => {
    expect(Object.fromEntries(dependents(lib, productId("stock-beef")).map((d) => [d.impl, d.pin]))).toEqual({
      "demi-glace-beef": "stock-beef-brown-pressure-cooked",
      "french-onion-soup": "buy",
      // Through the demi-glace (complex.json).
      "boeuf-bourguignon-chefsteps": "stock-beef-brown-pressure-cooked",
      "poutine-modern": "stock-beef-brown-pressure-cooked",
      "menu-chefsteps-tasting": "stock-beef-brown-pressure-cooked",
    });
    expect(
      dependents(lib, productId("stock-vegetable"))
        .map((d) => d.impl)
        .sort(),
    ).toEqual([
      "menu-fall-dinner",
      // Its liquid is a choice: toasted corn stock (a subtype), bought vegetable stock, or water (plated.json, #126).
      "polenta-pressure-cooked-mcah",
      "risotto-butternut-pressure-cooker",
      "risotto-corn-pressure-cooker",
      "soup-roasted-broccoli-buttermilk",
    ]);
  });

  it("allergens come from bought leaves, and a subtype carries its parents' allergens", () => {
    const of = (l: typeof lib, id: string) => Object.keys(Object.fromEntries(allergens(expand(l, id), l)));
    // EU allergens (operator, 2026-11-01, #126): celery, mustard, and sulfites (wine) are tagged too.
    expect(of(lib, "stock-vegetable-hearty")).toEqual(["celery"]);
    expect(of(lib, "chicken-breasts-bourbon-mustard")).toEqual(["dairy", "gluten", "mustard", "soy", "wheat"]);
    expect(of(lib, "risotto-perfect")).toEqual(["dairy", "sulfites"]);
    const crunchy: Implementation = {
      id: "pb-toast",
      produces: [{ port: "out", product: productId("pb-toast") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [{ id: "pb", kind: "input", product: productId("peanut-butter-crunchy"), qty: "2 [tbs_us]" }],
      outputs: { out: { from: "pb" } },
    };
    const l = buildLibrary([
      ...bundles,
      {
        format: "recipe-graph/2.0",
        products: [
          {
            id: productId("peanut-butter-crunchy"),
            slug: "peanut-butter-crunchy",
            name: "crunchy peanut butter",
            is_a: [productId("peanut-butter")],
          },
        ],
        implementations: [crunchy],
      },
    ]);
    expect(l.issues).toEqual([]);
    expect(of(l, "pb-toast")).toEqual(["peanut"]);
  });
});

describe("menu composition", () => {
  const MENU = "menu-fall-dinner";
  const STOCK = "batch:stock-chicken-brown-pressure-cooked";
  const CREAM = "batch:whipped-cream-electric-mixer";
  const decided = (exp: ReturnType<typeof expand>, path: string) => exp.decisions.find((d) => d.path === path);
  const node = (exp: ReturnType<typeof expand>, path: string) => exp.nodes.find((n) => n.path === path);
  const sel = (exp: ReturnType<typeof expand>, at: string) => exp.selections.find((s) => s.at === at)!;
  const withImpls = (...implementations: Implementation[]) =>
    buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations }]);

  it("a meal is an Implementation with one output per dish; only the dessert has an assembly step", () => {
    const exp = expand(lib, MENU);
    expect(exp.issues).toEqual([]);
    expect([decided(exp, "soup/stock"), decided(exp, "main/stock")]).toMatchObject([
      { option: "chicken-homemade", by: "parent" },
      { option: "homemade", by: "parent" },
    ]);
    expect(decided(exp, "cream")).toMatchObject({ option: "mixer", by: "default" });
    expect(exp.outputs).toEqual({
      soup: "soup/serve",
      main: "main/serve",
      biscuits: "biscuits/cool",
      dessert: "plate_dessert",
      leftover_pie: "dessert/cool",
    });
    expect(node(exp, "plate_dessert")!.inputs.map((e) => e.from)).toEqual(["dessert/cool", "cream"]);
  });

  it("amounts are per guest: each use's rate times the guests param", () => {
    const ten = expand(lib, MENU, { params: { guests: "10 {guest}" } });
    expect(ten.issues).toEqual([]);
    expect(["soup", "main", "biscuits", "dessert", "cream"].map((at) => displayQuantity(sel(ten, at).demand))).toEqual([
      "10 cups",
      "10 servings",
      "20 biscuits",
      "10 servings",
      "20 tbsp",
    ]);
    const menu = lib.implementations.get(MENU)!;
    const bad = {
      ...menu,
      id: "menu-bad-rate",
      nodes: menu.nodes.map((n) => (n.id === "soup" ? { ...n, qty: "1 [cup_us] per {table}" } : n)),
    };
    expect(graphIssues(bad)).toEqual(["menu-bad-rate/soup: 1 [cup_us] per {table}: no param counted in {table}"]);
  });

  it("the leftover pie is an output: what the plated dessert doesn't take from the whole pie", () => {
    expect(displayQuantity(sel(expand(lib, MENU), "dessert").surplus!)).toBe("about 2 servings");
    expect(sel(expand(lib, MENU, { params: { guests: "8 {guest}" } }), "dessert").surplus).toBeUndefined();
    expect(displayQuantity(sel(expand(lib, MENU, { params: { guests: "10 {guest}" } }), "dessert").surplus!)).toBe(
      "about 6 servings",
    );
  });

  it("two dishes that pin the same stock recipe share one batch at exactly the summed demand, split by edges", () => {
    const exp = expand(lib, MENU);
    const b = exp.batches.find((x) => x.path === STOCK);
    expect(b!.members.map((m) => [m.path, displayQuantity(m.demand)])).toEqual([
      ["soup/stock", "about ⅞ qt"],
      ["main/stock", "1½ qt"],
    ]);
    // 0.9 qt + 1.5 qt = 9.6 cups at 240 g: 2304 g of the 3000 g recipe.
    expect(quantityRatio(b!.made, parseQuantity("3000 g"))).toEqual(rat(96, 125));
    expect(exp.nodes.filter((n) => n.node.id === "bones").map((n) => n.path)).toEqual([`${STOCK}/bones`]);
    expect(node(exp, "main/stock")).toMatchObject({ batch: STOCK, inputs: [{ from: `${STOCK}/strain.stock` }] });
    expect(sel(exp, "main/stock")).toMatchObject({
      impl: "stock-chicken-brown-pressure-cooked",
      batch: STOCK,
      problems: [],
    });
    expect(decided(exp, STOCK)).toMatchObject({ option: "together", by: "default", options: ["together", "separate"] });
    // The soup's "the rest, as needed" edges stay relative to its own portion.
    expect(node(exp, "soup/simmer")!.inputs.find((e) => e.from === "soup/stock")).toMatchObject({
      qty: "remainder",
      asNeeded: true,
    });
  });

  it("the cook can keep a shared batch separate; the decision is recorded as theirs", () => {
    const exp = expand(lib, MENU, { choose: { [STOCK]: "separate" } });
    expect(exp.issues).toEqual([]);
    expect(exp.batches.map((b) => b.path)).toEqual([CREAM]);
    expect(decided(exp, STOCK)).toMatchObject({ option: "separate", by: "cook" });
    expect(
      exp.nodes
        .filter((n) => n.node.id === "bones")
        .map((n) => n.path)
        .sort(),
    ).toEqual(["main/stock/bones", "soup/stock/bones"]);
  });

  it("a progressive state splits one batch: whip all the cream to soft, take out the pie's share, whip the rest stiff", () => {
    const exp = expand(lib, MENU);
    expect(exp.issues).toEqual([]);
    const b = exp.batches.find((x) => x.path === CREAM)!;
    expect(b.members.map((m) => [m.path, m.state["peak"], displayQuantity(m.demand)])).toEqual([
      ["main/cream", "stiff", "1⅛ cups"],
      ["cream", "soft", "12 tbsp"],
    ]);
    expect(displayQuantity(b.made)).toBe("1⅞ cups");
    expect(node(exp, `${CREAM}/high@soft`)).toMatchObject({
      state: { peak: "soft" },
      inputs: [{ from: `${CREAM}/medium/medium` }],
    });
    expect(node(exp, `${CREAM}/high`)).toMatchObject({
      state: { peak: "stiff" },
      inputs: [{ from: `${CREAM}/high@soft`, qty: "remainder" }],
    });
    expect(node(exp, "cream")!.inputs).toMatchObject([{ from: `${CREAM}/high@soft` }]);
    expect(node(exp, "main/cream")!.inputs).toMatchObject([{ from: `${CREAM}/high` }]);
    // A different method for the pie's cream: no shared batch.
    expect(expand(lib, MENU, { choose: { cream: "hand" } }).batches.map((x) => x.path)).toEqual([STOCK]);
  });

  it("a choice option that is a use may bind the parent's inputs into the child's open inputs", () => {
    const sweet: Implementation = {
      id: "sweet-cream",
      produces: [{ port: "out", product: productId("whipped-cream") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        { id: "sugar", kind: "input", product: productId("sugar-granulated"), qty: "1 [tbs_us]" },
        {
          id: "cream",
          kind: "choice",
          default: "mixer",
          options: {
            mixer: {
              product: productId("whipped-cream"),
              state: { peak: "soft" },
              qty: "1 [cup_us]",
              measured: "before",
              select: { implementation: "whipped-cream-electric-mixer" },
              bind: { sweetener: { from: "sugar" } },
            },
          },
        },
      ],
      outputs: { out: { from: "cream" } },
    };
    const exp = expand(withImpls(sweet), "sweet-cream");
    expect(node(exp, "cream/sweetener")).toMatchObject({ boundFrom: "sugar", inputs: [{ from: "sugar" }] });
    expect(expand(lib, MENU, { choose: { cream: "blender" } }).issues).toEqual([
      "cream: whipped-cream-blender: 12 [tbs_us] is below its min 1 [cup_us]",
    ]);
  });

  it("every dish Product carries a serving fact; anything counted in servings must", () => {
    const dishes = [
      "pancakes",
      "waffles",
      "biscuits",
      "cornbread",
      "broccoli-soup",
      "flour-tortillas",
      "apple-pie",
      "lemon-chiffon-pie",
      "peanut-butter-pie",
      "risotto-parmesan",
      "risotto-corn",
      "risotto-butternut-squash",
      "chicken-breasts-pan-sauce",
      "french-onion-soup",
      "irish-coffee",
      "rhubarb-fool",
      "chocolate-pots-de-creme",
      "apple-pie-with-whipped-cream",
    ];
    for (const id of dishes)
      expect(
        lib.products.get(productId(id))!.conversions!.some((c) => `${c.qty} ${c.equals}`.includes("{serving}")),
      ).toBe(true);
    const stew: Implementation = {
      id: "stew",
      produces: [{ port: "out", product: productId("stew") }],
      params: { servings: { kind: "scale", default: "4 {serving}" } },
      nodes: [{ id: "water", kind: "input", product: productId("water"), qty: "1 L" }],
      outputs: { out: { from: "water" } },
    };
    const l = buildLibrary([
      ...bundles,
      {
        format: "recipe-graph/2.0",
        products: [{ id: productId("stew"), slug: "stew", name: "stew" }],
        implementations: [stew],
      },
    ]);
    expect(l.issues).toEqual(["product stew: counted in {serving} but has no serving fact"]);
  });

  it("portions: the Product's serving (pie), the menu's own amount (soup), or the recipe's servings (risotto)", () => {
    const exp = expand(lib, MENU);
    expect(line(exp, "buttermilk")).toBe("3 cups (need about 2⅝)");
    expect(displayQuantity(node(exp, "soup/broccoli")!.qty!)).toBe("about 1¼ lb");
    expect(displayQuantity(node(exp, "main/rice")!.qty!)).toBe("2¼ cups");
    const menu = lib.implementations.get(MENU)!;
    const byServing = {
      ...menu,
      id: "menu-soup-servings",
      nodes: menu.nodes.map((n) => (n.id === "soup" ? { ...n, qty: "1 {serving} per {guest}" } : n)),
    };
    const soup = expand(withImpls(byServing), "menu-soup-servings");
    // The Product's 1½-cup serving: 9 cups of a 10-cup recipe, approximate.
    expect(displayQuantity(node(soup, "soup/broccoli")!.qty!)).toBe("about 1¾ lb");
  });

  it("whole pies only: 6 servings of pie is 3/4 of a pie, so the recipe makes 1; 10 guests make 2; a cook's half pie makes 1", () => {
    const exp = expand(lib, MENU);
    expect(displayQuantity(sel(exp, "dessert").demand)).toBe("6 servings");
    expect(displayQuantity(sel(exp, "dessert").made!)).toBe("1 pie");
    expect(displayQuantity(sel(exp, "dessert/dough").demand)).toBe("1 crust");
    const ten = expand(lib, MENU, { params: { guests: "10 {guest}" } });
    expect(displayQuantity(sel(ten, "dessert").made!)).toBe("2 pies");
    expect(displayQuantity(sel(ten, "dessert/dough").demand)).toBe("2 crusts");
    for (const id of ["apple-pie-gooey", "apple-pie-pecan-bourbon-caramel", "lemon-chiffon-pie", "peanut-butter-pie"]) {
      expect(lib.implementations.get(id)!.params["pies"]!.step).toBe("1 {pie}");
    }
    const half = expand(lib, "apple-pie-gooey", { params: { pies: "1/2 {pie}" } });
    expect(half.rounded).toMatchObject({ param: "pies" });
    expect(displayQuantity(half.rounded!.made)).toBe("1 pie");
    expect(displayQuantity(half.selections[0]!.demand)).toBe("2 crusts");
    const pie = lib.implementations.get("apple-pie-pecan-bourbon-caramel")!;
    const bad = { ...pie, id: "pie-bad-step", params: { pies: { ...pie.params["pies"]!, step: "100 g" } } };
    expect(withImpls(bad).issues).toEqual(["pie-bad-step: param pies step 100 g not comparable with 1 {pie}"]);
  });

  it("the shopping list merges one Product's measures through its facts, then totals in its biggest sensible purchase unit", () => {
    const exp = expand(lib, MENU);
    const butter = (l: ReturnType<typeof shoppingList>) =>
      l.lines.find((x) => x.product === productId("butter-unsalted"))!.totals;
    expect(butter(shoppingList(exp))).toHaveLength(2);
    // About 5½ sticks: 2 lb would waste more than a stick, so sticks.
    expect(butter(shoppingList(exp, lib))).toEqual(["6 sticks (need about 5½)"]);
    const sticks = (n: string): Implementation => ({
      id: `butter-${n}`,
      produces: [{ port: "out", product: productId("butter-unsalted") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [{ id: "b", kind: "input", product: productId("butter-unsalted"), qty: `${n} {stick}` }],
      outputs: { out: { from: "b" } },
    });
    const l = withImpls(sticks("15"), sticks("5"));
    // 3¾ lb: 4 lb wastes one stick, which is fine.
    expect(butter(shoppingList(expand(l, "butter-15"), l))).toEqual(["4 lb (need about 3¾)"]);
    expect(butter(shoppingList(expand(l, "butter-5"), l))).toEqual(["5 sticks"]);
    // No fact links a count of onions to grams, so those stay apart.
    expect(shoppingList(exp, lib).lines.find((x) => x.product === productId("onion-yellow"))!.totals).toHaveLength(2);
  });

  it("allergens per output follow the shared batch into both dishes and the cream into the dessert", () => {
    const exp = expand(lib, MENU);
    const of = (port: string) => {
      const paths = upstream(exp, port);
      return Object.keys(Object.fromEntries(allergens(exp, lib, (p) => paths.has(p))));
    };
    expect(["soup", "main"].map((port) => upstream(exp, port).has(`${STOCK}/bones`))).toEqual([true, true]);
    // The soup's ground mustard carries the EU's mustard tag (operator, 2026-11-01, #126).
    expect(of("soup")).toEqual(["dairy", "mustard"]);
    expect(of("biscuits")).toEqual(["dairy", "gluten", "wheat"]);
    expect(of("dessert")).toEqual(["dairy", "egg", "gluten", "tree-nut", "wheat"]);
    expect(upstream(exp, "dessert").has(`${CREAM}/medium/cream`)).toBe(true);
  });

  it("nested shared batches: a batch inside a batch joins a third use elsewhere", () => {
    const leaf = (id: string, product: string): Implementation => ({
      id,
      produces: [{ port: "out", product: productId(product) }],
      params: { amt: { kind: "scale", default: "100 g" } },
      nodes: [{ id: "sugar", kind: "input", product: productId("sugar-granulated"), qty: "100 g" }],
      outputs: { out: { from: "sugar" } },
    });
    const use = (id: string, product: string, qty: string, impl: string): Node => ({
      id,
      kind: "use",
      product: productId(product),
      qty,
      measured: "after",
      select: { implementation: impl },
    });
    const x: Implementation = {
      ...leaf("x-make", "px"),
      nodes: [use("y", "py", "50 g", "y-make")],
      outputs: { out: { from: "y" } },
    };
    const root: Implementation = {
      id: "xy-root",
      produces: [{ port: "out", product: productId("pr") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        use("a", "px", "100 g", "x-make"),
        use("b", "px", "100 g", "x-make"),
        use("c", "py", "50 g", "y-make"),
        { id: "mix", kind: "op", technique: techniqueId("combine"), in: ["a", "b", "c"], text: "Mix." },
      ],
      outputs: { out: { from: "mix" } },
    };
    const l = buildLibrary([
      ...bundles,
      {
        format: "recipe-graph/2.0",
        products: ["px", "py", "pr"].map((id) => ({ id: productId(id), slug: id, name: id })),
        implementations: [leaf("y-make", "py"), x, root],
      },
    ]);
    expect(l.issues).toEqual([]);
    const exp = expand(l, "xy-root");
    expect(exp.issues).toEqual([]);
    expect(exp.batches.map((b) => [b.path, displayQuantity(b.made), b.members.map((m) => m.path)])).toEqual([
      ["batch:x-make", "200 g", ["a", "b"]],
      ["batch:y-make", "150 g", ["c", "batch:x-make/y"]],
    ]);
    expect(line(exp, "sugar-granulated")).toBe("150 g");
    expect(node(exp, "mix")!.inputs.map((e) => e.from)).toEqual(["a", "b", "c"]);

    // Resolve the same option three ways. The nested batch must retain all the original paths and owners.
    const y = leaf("y-make", "py");
    y.nodes.push({
      id: "salt",
      kind: "choice",
      default: "omit",
      options: { include: { product: productId("salt"), qty: "1 g" }, omit: { inline: [], result: { absent: true } } },
    });
    const parent = Implementation.parse({
      ...root,
      nodes: root.nodes.map((n) => (n.id === "a" ? { ...n, choose: { "y/salt": "omit" } } : n)),
    });
    const nested = expand(withImpls(parent, x, y), parent.id, { choose: { "c/salt": "omit" } });
    expect(nested.issues).toEqual([]);
    const choice = decided(nested, "batch:y-make/salt");
    expect(choice).toMatchObject({
      members: [
        { path: "c/salt", by: "cook", option: "omit" },
        { path: "a/y/salt", by: "parent", option: "omit" },
        { path: "b/y/salt", by: "default", option: "omit" },
      ],
    });
    const { expansion } = combineCooks([{ name: "mon", expansion: nested }]);
    expect(decided(expansion, "mon/batch:y-make/salt")?.members?.map((d) => d.path)).toEqual([
      "mon/c/salt",
      "mon/a/y/salt",
      "mon/b/y/salt",
    ]);

    // A literal include is a single decision for each member.
    y.nodes.push({
      id: "flavor",
      kind: "choice",

      default: "include",
      options: {
        include: { product: productId("sugar-granulated"), qty: "1 g" },
        chocolate: { product: productId("chocolate"), qty: "5 g" },
      },
    });
    const flavored = expand(withImpls(parent, x, y), parent.id, {
      choose: { "a/y/flavor": "include", "b/y/flavor": "include", "c/flavor": "include" },
    });
    expect(flavored.issues).toEqual([]);
    const decisions = flavored.decisions.filter((d) => d.path === "batch:y-make/flavor");
    expect(decisions.map((d) => d.options)).toEqual([["include", "chocolate"]]);
    for (const d of decisions) {
      expect(d.members?.map((m) => [m.path, m.options])).toEqual([
        ["c/flavor", d.options],
        ["a/y/flavor", d.options],
        ["b/y/flavor", d.options],
      ]);
    }
  });

  it("uses that bind parent inputs never batch", () => {
    const cream = (id: string, bind: boolean): Node => ({
      id,
      kind: "use",
      product: productId("whipped-cream"),
      state: { peak: "soft" },
      qty: "1 [cup_us]",
      measured: "before",
      select: { implementation: "whipped-cream-electric-mixer" },
      ...(bind ? { bind: { sweetener: { from: "sugar" } } } : {}),
    });
    const two = (bind: boolean): Implementation => ({
      id: `two-creams-${bind}`,
      produces: [{ port: "out", product: productId("whipped-cream") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        { id: "sugar", kind: "input", product: productId("sugar-granulated"), qty: "1 [tbs_us]" },
        cream("a", bind),
        cream("b", false),
        { id: "mix", kind: "op", technique: techniqueId("combine"), in: ["a", "b", "sugar"], text: "Mix." },
      ],
      outputs: { out: { from: "mix" } },
    });
    const l = withImpls(two(true), two(false));
    expect(expand(l, "two-creams-true").batches.map((b) => b.impl)).toEqual(["whipped-cream-pourable"]);
    expect(expand(l, "two-creams-false").batches.map((b) => displayQuantity(b.made))).toEqual(["2 cups"]);
  });
});

describe("complex composition (#10): depth, fan-in, and partly used sub-recipes", () => {
  const MENU = "menu-chefsteps-tasting";
  const DEMI = "batch:demi-glace-beef";
  const sel = (exp: ReturnType<typeof expand>, at: string) => exp.selections.find((s) => s.at === at)!;
  const node = (exp: ReturnType<typeof expand>, path: string) => exp.nodes.find((n) => n.path === path);
  const shown = (q: Parameters<typeof displayQuantity>[0] | undefined) => (q ? displayQuantity(q) : undefined);

  it("a use's step makes whole recipes; what the plate doesn't take is a leftover output", () => {
    const exp = expand(lib, "poutine-modern");
    expect(exp.issues).toEqual([]);
    expect(
      ["demi", "sauce", "fries"].map((at) => [
        at,
        shown(sel(exp, at).demand),
        shown(sel(exp, at).made),
        shown(sel(exp, at).surplus),
      ]),
    ).toEqual([
      ["demi", "100 g", "225 g", "125 g"],
      ["sauce", "75 g", "600 g", "525 g"],
      ["fries", "275 g", "330 g", "55 g"],
    ]);
    const text = renderExpansion(exp, lib);
    expect(text).toContain("demi_left: beef demi-glace ← demi/season (left over: 125 g)");
    expect(text).toContain("fries_left: thin-cut French fries ← fries/season (left over: 55 g)");
    expect(renderImplementation(lib.implementations.get("poutine-modern")!, lib)).toContain(
      "100 g per serving beef demi-glace (in whole batches of 225 g)",
    );
  });

  it("gram sub-recipes scale from servings, rounded up to whole batches: ceil(demand / one recipe)", () => {
    const exp = expand(lib, "poutine-modern", { params: { servings: "3 {serving}" } });
    expect(
      ["demi", "sauce", "fries"].map((at) => [
        at,
        shown(sel(exp, at).demand),
        shown(sel(exp, at).made),
        shown(sel(exp, at).surplus),
      ]),
    ).toEqual([
      ["demi", "300 g", "450 g", "150 g"],
      ["sauce", "225 g", "600 g", "375 g"],
      ["fries", "825 g", "990 g", "165 g"],
    ]);
    expect(line(exp, "potatoes-russet")).toBe("3600 g");
  });

  it("the menu makes the demi-glace for the bourguignon and the poutine together, four recipe levels deep: two whole batches", () => {
    const exp = expand(lib, MENU);
    expect(exp.issues).toEqual([]);
    const b = exp.batches.find((x) => x.path === DEMI)!;
    expect(b.members.map((m) => [m.path, displayQuantity(m.demand)])).toEqual([
      ["beef/demi", "225 g"],
      ["poutine/demi", "200 g"],
    ]);
    // 425 g is more than one 225 g batch, so two.
    expect(displayQuantity(b.made)).toBe("450 g");
    // Joining the batch, a member keeps only its demand; the batch reports what's made.
    expect([sel(exp, "poutine/demi").batch, sel(exp, "poutine/demi").made, sel(exp, "poutine/demi").surplus]).toEqual([
      DEMI,
      undefined,
      undefined,
    ]);
    expect(shown(sel(exp, DEMI).surplus)).toBe("25 g");
    expect(exp.nodes.filter((n) => n.node.id === "feet").map((n) => n.path)).toEqual([`${DEMI}/stock/feet`]);
    expect(quantityRatio(sel(exp, `${DEMI}/stock`).demand, parseQuantity("1300 g"))).toEqual(rat(2));
  });

  it("a shared batch that fits in one recipe makes one", () => {
    const exp = expand(lib, MENU, { params: { guests: "1 {guest}" } });
    expect(shown(sel(exp, DEMI).demand)).toBe("106¼ g");
    expect(shown(exp.batches.find((x) => x.path === DEMI)!.made)).toBe("225 g");
    expect(shown(sel(exp, DEMI).surplus)).toBe("118¾ g");
  });

  it("kept separate, each demi-glace is its own, and their stocks then share a batch", () => {
    const exp = expand(lib, MENU, { choose: { [DEMI]: "separate" } });
    expect(exp.issues).toEqual([]);
    expect(shown(sel(exp, "poutine/demi").surplus)).toBe("25 g");
    expect(exp.batches.map((b) => [b.path, displayQuantity(b.made)])).toEqual([
      ["batch:stock-beef-brown-pressure-cooked", "2600 g"],
    ]);
  });

  it("a sub-recipe asked partway: the parcooked roots skip their own steaming, and the bourguignon steams them", () => {
    const exp = expand(lib, "boeuf-bourguignon-chefsteps");
    expect(exp.issues).toEqual([]);
    expect(node(exp, "roots/steam")).toBeUndefined();
    expect(node(exp, "roots/season")).toBeUndefined();
    expect(node(exp, "finish_roots")!.inputs.map((e) => e.from)).toEqual(["roots/shock", "steam_water"]);
    expect(node(expand(lib, "baby-root-vegetables-chefsteps"), "steam")).toBeDefined();
  });

  it("one use, two outputs: the duck plate takes the breast and, as duck.crumble, the crumble from the same expansion", () => {
    const exp = expand(lib, "duck-beet-chocolate-chefsteps");
    expect(exp.issues).toEqual([]);
    expect(exp.selections.filter((s) => s.impl === "duck-breast-sous-vide-crumble")).toHaveLength(1);
    expect(node(exp, "plate_up")!.inputs.map((e) => e.from)).toEqual([
      "portion",
      "roasted/cut",
      "strain_beets.beets",
      "melt",
      "duck/season",
      "blush",
      "spinach",
    ]);
    expect(node(exp, "dry")!.inputs.map((e) => e.from)).toEqual(["duck/cook"]);
    const bad = { ...lib.implementations.get("duck-beet-chocolate-chefsteps")!, id: "duck-bad-port" };
    bad.nodes = bad.nodes.map((n) =>
      n.id === "plate_up" && n.kind === "op"
        ? { ...n, in: [...n.in!.filter((i) => i !== "duck.crumble"), "duck.skin"] }
        : n,
    );
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [bad] }]);
    expect(expand(l, "duck-bad-port").issues).toEqual(["duck.skin: the sub-recipe has no output skin"]);
  });

  it("the canapé's beet gel is a whole recipe for a few rings; the rest is left over", () => {
    const exp = expand(lib, MENU);
    expect([shown(sel(exp, "canape/gel").demand), shown(sel(exp, "canape/gel").surplus)]).toEqual(["200 ml", "300 ml"]);
    expect(allergens(expand(lib, "beet-caviar-blini-chefsteps"), lib).get("fish")).toEqual([productId("ikura")]);
  });

  it("beef is tagged on the bought stock and on the homemade stock's meat (operator, 2026-11-01)", () => {
    expect(allergens(expand(lib, "french-onion-soup"), lib).get("beef")).toEqual([productId("stock-beef")]);
    // The demi-glace's red wine adds sulfites, an EU allergen (operator, 2026-11-01, #126).
    expect([...allergens(expand(lib, "poutine-modern"), lib).keys()].sort()).toEqual(["beef", "dairy", "sulfites"]);
  });
});

describe("inline work and explicit joins", () => {
  const cake = lib.implementations.get("devils-food-cake-bravetart")!;
  const members = ["crumbs", "grind_crumbs", "coat_crumbs"];
  const choice = {
    kind: "choice",
    id: "coating",
    default: "omit",
    options: { include: { inline: members, result: "coat_crumbs" }, omit: { inline: [], result: "chill" } },
  };
  const build = (options: unknown = choice.options) =>
    Implementation.parse({
      ...cake,
      nodes: [...cake.nodes.filter((n) => n.id !== "coating"), { ...choice, options }],
    });
  it("selects crumbs, grinding and coating together or returns the chilled cake", () => {
    const impl = build();
    expect(graphIssues(impl)).toEqual([]);
    const library = { ...lib, implementations: new Map(lib.implementations).set(impl.id, impl) };
    for (const pick of ["include", "omit"]) {
      const exp = expand(library, impl.id, { choose: { coating: pick } });
      expect(exp.issues).toEqual([]);
      expect(exp.decisions.filter((d) => d.path === "coating")).toMatchObject([{ option: pick, by: "cook" }]);
      expect(exp.nodes.find((x) => x.path === "temper")?.inputs).toEqual([
        { from: pick === "include" ? "coat_crumbs" : "chill" },
      ]);
      expect(exp.nodes.filter((x) => members.includes(x.path)).map((x) => x.path)).toEqual(
        pick === "include" ? members : [],
      );
    }
    expect(lintImplementation(impl, library).filter((f) => f.severity === "error")).toEqual([]);
  });
  it.each([
    ["chill.missing", "unknown result port"],
    ["grind_crumbs", "private result"],
    ["temper", "cycle"],
    [{ absent: true }, "required draw"],
  ] as const)("rejects an invalid alternative %j even when inactive", (result, message) => {
    const impl = build({ ...choice.options, omit: { inline: [], result } });
    expect(
      graphIssues({
        ...impl,
        nodes: impl.nodes.map((n) => (n.kind === "choice" ? { ...n, default: "include" } : n)),
      }).join(),
    ).toContain(message);
  });
  it.each([
    ["include", "drizzle"],
    ["omit", "set"],
  ])("retains the declared output and storage when topping is %s", (topping, step) => {
    const pie = structuredClone(lib.implementations.get("peanut-butter-pie")!);
    pie.outputs.out!.storage = [{ max: "10 min" }];
    const library = { ...lib, implementations: new Map(lib.implementations).set(pie.id, pie) };
    const exp = expand(library, pie.id, { choose: { topping } });
    expect(exp.outputs.out).toBe(step);
    expect(
      storedOutput(
        exp.nodes.find((n) => n.path === step)!,
        library,
      ),
    ).toEqual({ product: pie.produces[0]!.product, storage: [{ max: "10 min" }] });
  });
  it("prompts for a nested garnish only when reached and keeps the shared food", () => {
    const impl = Implementation.parse({
      ...cake,
      nodes: [
        ...cake.nodes
          .filter((n) => !members.includes(n.id) && n.id !== "coating")
          .map((n) => (n.id === "temper" ? { ...n, in: ["chill", { from: "topping", accepts_absence: true }] } : n)),
        {
          id: "flavor",
          kind: "choice",
          default: "one",
          options: {
            one: { product: productId("sugar"), qty: "1 g" },
            two: { product: productId("milk"), qty: "2 g" },
          },
        },
        {
          id: "topping",
          kind: "choice",
          default: "off",
          options: { on: { inline: ["flavor"], result: "flavor" }, off: { inline: [], result: { absent: true } } },
        },
      ],
    });
    expect(graphIssues(impl)).toEqual([]);
    const library = { ...lib, implementations: new Map(lib.implementations).set(impl.id, impl) };
    const run = (topping: string) => expand(library, impl.id, { choose: { topping, flavor: "two" } });
    expect(run("off").decisions.map((d) => d.path)).not.toContain("flavor");
    expect(run("off").nodes.find((n) => n.path === "temper")?.inputs).toEqual([{ from: "chill" }]);
    expect(run("on").nodes.find((n) => n.path === "temper")?.inputs).toEqual([{ from: "chill" }, { from: "flavor" }]);
    expect(run("on").decisions.find((d) => d.path === "flavor")).toMatchObject({ option: "two", by: "cook" });
  });
  it("drops a control dependency and its equipment work together", () => {
    const cream = lib.implementations.get("whipped-cream-by-hand")!;
    const impl = Implementation.parse({
      ...cream,
      nodes: [
        ...cream.nodes
          .filter((n) => n.id !== "cold_tools")
          .map((n) => (n.id === "whisk" ? { ...n, after: ["cold"] } : n)),
        {
          id: "cold",
          kind: "choice",
          default: "skip",
          options: {
            yes: { inline: ["chill"], result: { after: "chill" } },
            skip: { inline: [], result: { absent: true } },
          },
        },
      ],
    });
    expect(graphIssues(impl)).toEqual([]);
    const library = { ...lib, implementations: new Map(lib.implementations).set(impl.id, impl) };
    for (const cold of ["skip", "yes"]) {
      const exp = expand(library, impl.id, { choose: { cold } });
      expect(exp.nodes.some((x) => x.path === "chill")).toBe(cold === "yes");
      expect(exp.nodes.find((x) => x.path === "whisk")?.after).toEqual(cold === "yes" ? ["chill"] : []);
    }
  });
});

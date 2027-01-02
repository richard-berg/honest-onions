import { productId, techniqueId } from "./references.ts";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { buildLibrary, inlineWithLineage } from "../src/core/index.ts";
import { RULES, lintImplementation, refactorSuggestions } from "../src/lint/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const impl = (nodes: unknown[], outputs: Record<string, unknown> = { out: { from: "last" } }) =>
  Implementation.parse({ id: "t", produces: [{ port: "out", product: productId("p") }], params: {}, nodes, outputs });
const rules = (i: Implementation) => lintImplementation(i, lib).map((s) => `${s.rule} ${s.at}`);
const water = { id: "water", kind: "input", product: productId("water"), qty: "2 [qt_us]" };
const op = (id: string, inputs: unknown[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("x"),
  text: id,
  in: inputs,
  ...extra,
});

const recorded = (ids: ReadonlySet<string>) =>
  bundles.flatMap((b) =>
    ((b.expect?.["lint"] ?? []) as Array<{ rule: string; at: string }>)
      .filter((e) => ids.has(e.rule))
      .map((e) => `${e.rule} ${e.at}`),
  );

describe("lint rules on the fixtures", () => {
  const expected = recorded(new Set(RULES.map((r) => r.id)));
  const found = bundles.flatMap((b) => b.implementations.flatMap((i) => rules(i)));

  it("find nothing a fixture doesn't expect", () => {
    expect(found.filter((f) => !expected.includes(f))).toEqual([]);
  });

  it("find everything a fixture expects", () => {
    expect(expected.filter((e) => !found.includes(e))).toEqual([]);
  });
});

describe("hon lint", () => {
  const root = join(import.meta.dirname, "../../..");
  const lint = (...ids: string[]) =>
    execFileSync(process.execPath, ["packages/engines/src/cli.ts", "lint", ...ids], { cwd: root, encoding: "utf8" });
  const raw = "biscuits-flaky-buttermilk-l0";

  it("shows both maturity suggestions for an L0 import as recorded warnings", () => {
    const marked = "(expected: recorded in expect.lint)";
    expect(lint(raw).trimEnd().split("\n")).toEqual([
      raw,
      `  warning maturity-l1 ${raw}: Parse the 8 raw ingredient lines into quantities, units, and resolved Products. ${marked}`,
      `  warning maturity-l2 ${raw}: Add ingredient-to-operation edges, time models, and equipment. ${marked}`,
    ]);
  });

  it("reports the recorded rules and maturity suggestions across the library, leaving author hints opt-in", () => {
    const ids = new Set([...RULES.map((r) => r.id), "maturity-l1", "maturity-l2"]);
    const found = [...lint().matchAll(/^ {2}(?:warning|error) (\S+ \S+): /gm)].map((m) => m[1]);
    expect(found.sort()).toEqual(recorded(ids).sort());
  });
});

describe("double-use", () => {
  it("allows a whole port in each method but flags two whole draws in one method", () => {
    const filling = "macerate.filling";
    const method = (extra: string[]) =>
      impl([
        op("macerate", [], { out: { filling: {} } }),
        op("warm", [filling]),
        op("steep", ["warm", ...extra]),
        op("bag", [filling]),
        {
          id: "last",
          kind: "choice",
          default: "sous-vide",
          options: {
            stovetop: { inline: ["warm", "steep"], result: "steep" },
            "sous-vide": { inline: ["bag"], result: "bag" },
          },
        },
      ]);
    expect(rules(method([]))).toEqual([]);
    expect(lintImplementation(method([filling]), lib)).toMatchObject([
      { rule: "double-use", at: "t/macerate.filling", message: "taken whole by more than one step: warm, steep" },
    ]);
  });

  it("counts only coexisting draws in nested alternatives, including inactive methods", () => {
    const choice = (id: string, a: string, b: string) => ({
      id,
      kind: "choice",
      default: "first",
      options: {
        first: { inline: [a], result: a },
        second: { inline: [b], result: b },
      },
    });
    const method = (extra: string[]) =>
      impl([
        water,
        op("cold", ["water"]),
        op("boil", ["water"]),
        op("simmer", ["water", ...extra]),
        choice("hot", "boil", "simmer"),
        choice("last", "cold", "hot"),
      ]);
    expect(rules(method([]))).toEqual([]);
    expect(rules(method(["water"]))).toEqual(["double-use t/water"]);
  });

  it("flags one input taken whole by two steps (the carbonara's pasta water)", () => {
    expect(rules(impl([water, op("heat", ["water"]), op("last", ["heat", "water"])]))).toContain("double-use t/water");
  });

  it("flags a whole draw beside a measured one, and two places for the rest", () => {
    expect(rules(impl([water, op("a", [{ from: "water", qty: "1 [cup_us]" }]), op("last", ["a", "water"])]))).toContain(
      "double-use t/water",
    );
    expect(
      rules(
        impl([
          water,
          op("a", [{ from: "water", qty: "remainder" }]),
          op("last", ["a", { from: "water", qty: "remainder" }]),
        ]),
      ),
    ).toContain("double-use t/water");
  });

  it("allows measured splits, as-needed draws, and an output that is the rest", () => {
    const ok = impl([
      water,
      op("a", [
        { from: "water", qty: "1 [cup_us]" },
        { from: "water", qty: "remainder", as_needed: true },
      ]),
      op("last", ["a", { from: "water", qty: "remainder", as_needed: true }]),
    ]);
    expect(rules(ok).filter((r) => r.startsWith("double-use"))).toEqual([]);
    const leftover = impl([op("make", []), op("last", [{ from: "make", qty: "1 [cup_us]" }])], {
      out: { from: "last" },
      left: { from: "make" },
    });
    expect(rules(leftover)).toEqual([]);
  });

  it("lets an unquantified input be drawn on by several steps (bench flour)", () => {
    const flour = { id: "flour", kind: "input", product: productId("flour") };
    expect(rules(impl([flour, op("knead", ["flour"]), op("last", ["knead", "flour"])]))).toEqual([]);
  });
});

describe("impossible-control", () => {
  it("flags finish-together with a step it waits for, either way round", () => {
    const control = { control: [{ type: "finish-together", with: "a" }] };
    expect(rules(impl([op("a", []), op("last", ["a"], control)]))).toContain("impossible-control t/last");
    expect(
      rules(impl([op("b", [], { control: [{ type: "finish-together", with: "last" }] }), op("last", ["b"])])),
    ).toContain("impossible-control t/b");
  });

  it("allows two independent steps that feed a third", () => {
    const i = impl([
      op("a", []),
      op("b", [], { control: [{ type: "finish-together", with: "a" }] }),
      op("last", ["a", "b"]),
    ]);
    expect(rules(i)).toEqual([]);
  });

  it("allows finish-together after a start-when: starting later doesn't stop the ops finishing together", () => {
    const i = impl([
      op("bake", []),
      op("sear", [], { control: [{ type: "start-when", from: "bake" }] }),
      op("roast", ["sear"], { control: [{ type: "finish-together", with: "bake" }] }),
      op("last", ["bake", "roast"]),
    ]);
    expect(rules(i)).toEqual([]);
  });
});

describe("unconsumed-port and unconsumed-rest", () => {
  it("flags a port nothing takes, and a port drawn only by measured amounts", () => {
    const i = impl([
      op("render", [], { out: { solids: {}, fat: {} } }),
      op("last", ["render.solids", { from: "render.fat", qty: "1 [tbs_us]" }]),
    ]);
    expect(rules(i)).toEqual(["unconsumed-rest t/render.fat"]);
    expect(rules(impl([op("render", [], { out: { solids: {}, fat: {} } }), op("last", ["render.solids"])]))).toEqual([
      "unconsumed-port t/render.fat",
    ]);
  });

  it("counts discards, outputs, and ordering-only steps as consumers", () => {
    const i = impl([
      op("render", [], { out: { solids: {}, fat: {} } }),
      { id: "toss", kind: "discard", in: ["render.fat"] },
      op("preheat", []),
      op("last", ["render.solids"], { after: ["preheat"] }),
    ]);
    expect(rules(i)).toEqual([]);
  });
});

describe("equivalent-mismatch", () => {
  const onion = (qty: string, equivalent: string) => ({
    id: "onion",
    kind: "input",
    product: productId("onion-yellow"),
    qty,
    prep: "chopped",
    equivalent: { qty: equivalent, measured: "after" },
  });

  it("warns when the source's estimate is far from what the Product facts predict", () => {
    // FDC: 1 medium onion is about 11/16 cup chopped; the source says 1 cup.
    expect(rules(impl([onion("1 {medium-onion}", "~1 [cup_us]"), op("last", ["onion"])]))).toEqual([
      "equivalent-mismatch t/onion",
    ]);
    expect(rules(impl([onion("2 {medium-onion}", "~1/2 [cup_us]"), op("last", ["onion"])]))).toEqual([
      "equivalent-mismatch t/onion",
    ]);
  });

  it("stays quiet within 25%, or when no fact links the units", () => {
    expect(rules(impl([onion("2 {medium-onion}", "~3/2 [cup_us]"), op("last", ["onion"])]))).toEqual([]);
    expect(rules(impl([onion("1 {medium-onion}", "~100 g"), op("last", ["onion"])]))).toEqual([]);
  });
});

describe("hidden-sub-recipe suggestions", () => {
  const lexicon = loadLexicon();
  const hints = (nodes: unknown[]) => refactorSuggestions(impl(nodes), lib, lexicon);

  it("matches the fixtures' requests to use a prepared Product, including a choice's shared prep", () => {
    const expected = bundles.flatMap((b) =>
      ((b.expect?.["lint"] ?? []) as Array<{ rule: string; at: string; suggest?: string }>).filter(
        (e) => e.rule === "hidden-sub-recipe" && e.suggest?.startsWith("use "),
      ),
    );
    const evidence = new Map([
      ["thinly sliced", { product: productId("onion-yellow"), technique: techniqueId("slice") }],
      ["toasted", { product: productId("pecans"), technique: techniqueId("toast") }],
      ["chopped fine", { product: productId("chocolate-bittersweet"), technique: techniqueId("chop") }],
    ]);
    expect(expected.map((e) => e.suggest!.split(", ")[1]).sort()).toEqual([...evidence.keys()].sort());
    const found = [...lib.implementations.values()].flatMap((i) => refactorSuggestions(i, lib, lexicon));
    for (const { rule, at, suggest } of expected) {
      const prep = suggest!.split(", ")[1]!;
      expect(found.filter((s) => s.rule === rule && s.at === at)).toMatchObject([
        { ...evidence.get(prep), suggest: expect.stringContaining(prep) },
      ]);
    }
  });

  it("keeps the preparation and measurement note, in node order, without adding warnings", () => {
    const i = impl([
      { id: "z", kind: "input", product: productId("onion-yellow"), prep: "thinly sliced (about 1 1/2 cups)" },
      { id: "a", kind: "input", product: productId("pecans"), prep: "toasted" },
      op("last", ["z", "a"]),
    ]);
    expect(refactorSuggestions(i, lib, lexicon)).toMatchObject([
      {
        at: "t/z",
        product: productId("onion-yellow"),
        technique: techniqueId("slice"),
        postcondition: "sliced",
        suggest: expect.stringContaining("thinly sliced (about 1 1/2 cups)"),
      },
      { at: "t/a", product: productId("pecans"), technique: techniqueId("toast"), postcondition: "toasted" },
    ]);
    expect(rules(i)).toEqual([]);
  });

  it("matches only a declared Product state and a unique Technique postcondition", () => {
    const product = {
      id: productId("root"),
      slug: "root",
      name: "root",
      state: { cut: { values: ["chopped", "sliced"] }, texture: { values: ["melted"] } },
    };
    const library = buildLibrary([
      Bundle.parse({ format: "recipe-graph/2.0", products: [product], implementations: [] }),
    ]);
    const input = { id: "a", kind: "input", product: productId("root") };
    const i = impl([{ ...input, state: { cut: "chopped" } }]);
    expect(refactorSuggestions(i, library, lexicon)).toMatchObject([
      { technique: techniqueId("chop"), postcondition: "chopped" },
    ]);
    for (const state of [
      { cut: "diced" },
      { size: "chopped" },
      { cut: ["chopped", "sliced"] },
      { cut: "chopped", texture: "melted" },
      { toString: "chopped" },
    ])
      expect(refactorSuggestions(impl([{ ...input, state }]), library, lexicon)).toEqual([]);
    const techniques = new Map([
      [techniqueId("one"), { postconditions: ["chopped"] }],
      [techniqueId("two"), { postconditions: ["chopped"] }],
    ]);
    expect(refactorSuggestions(i, library, { techniques })).toEqual([]);
    expect(refactorSuggestions(i, library, { techniques: new Map() })).toEqual([]);
  });

  it("skips negated or compound prep, utilities, unknown Products and mixed or pinned choices", () => {
    const input = { id: "a", kind: "input", product: productId("pecans"), prep: "chopped" };
    for (const prep of ["not chopped", "chopped and toasted", "unchopped", "chopped or sliced"])
      expect(hints([{ ...input, prep }])).toEqual([]);
    expect(hints([{ ...input, utility: true }])).toEqual([]);
    expect(hints([{ ...input, product: productId("missing") }])).toEqual([]);
    const a = { product: productId("pecans"), qty: "1 g" };
    for (const b of [
      { product: productId("water") },
      { ...a, select: { buy: {} }, measured: "after" },
      { inputs: [a] },
    ])
      expect(hints([{ id: "nuts", kind: "choice", default: "a", options: { a, b }, prep: "chopped" }])).toEqual([]);
  });
});

describe("opt-in refactor suggestions", () => {
  const lexicon = loadLexicon();
  const hints = (i: Implementation) => refactorSuggestions(i, lib, lexicon);
  const recipe = (id: string) => lib.implementations.get(id)!;

  it("requires one whole, unconditional draw for an explicit prep hint", () => {
    const nuts = { id: "nuts", kind: "input", product: productId("pecans"), qty: "1 [cup_us]" };
    const toast = op("toast", ["nuts"], { technique: techniqueId("toast"), text: "Toast {nuts}." });
    expect(hints(impl([nuts, toast]))).toMatchObject([{ at: "t/nuts", postcondition: "toasted" }]);
    for (const nodes of [
      [nuts, { ...toast, in: [{ from: "nuts", qty: "1/2 [cup_us]" }] }],
      [nuts, toast, op("more", ["nuts"])],
      [nuts, { ...toast, out: { solids: {}, liquid: {} } }],
      [nuts, { ...toast, technique: techniqueId("mix") }],
    ])
      expect(hints(impl(nodes))).toEqual([]);
  });

  it("explains every extraction, byproduct, narrowing and inline split requested in expect.lint", () => {
    const rules = new Set(["hidden-sub-recipe", "hidden-byproduct", "child-input-narrowing", "refactor-inline-split"]);
    const expected = bundles.flatMap((b) =>
      ((b.expect?.["lint"] ?? []) as Array<{ rule: string; at: string }>).filter((e) => rules.has(e.rule)),
    );
    const evidence = new Map([
      ["cornbread-brown-butter/buttermilk", /powder.*dry.*water.*wet/i],
      ["tortillas-buttermilk-bacon-fat/grease", /render.*bacon/i],
      ["soup-roasted-broccoli-buttermilk/onion", /thinly sliced/],
      ["soup-roasted-broccoli-buttermilk/lemon", /zest.*zested lemon/i],
      ["pancakes-dairy-free/buttermilk", /almond milk.*sweetened.*nut milk/i],
      ["apple-pie-pecan-bourbon-caramel/fit", /blind.bak.*shell/i],
      ["apple-pie-pecan-bourbon-caramel/pecans", /toasted/],
      ["lemon-chiffon-pie/lemons", /zest.*juice/i],
      ["stock-chicken-brown-pressure-cooked/strain.stock", /skim.*fat.*byproduct/i],
      ["stock-vegetable-hearty/leeks", /whites.*byproduct/i],
      ["chicken-breasts-bourbon-mustard/gelatin", /bloom.*gelatin.*stock.*homemade/i],
      ["irish-coffee/syrup", /demerara syrup.*2:1/],
      ["chocolate-pots-de-creme/yolks", /separate.*egg.*egg white/i],
      ["chocolate-pots-de-creme/chocolate", /chopped fine/],
    ]);
    expect(expected.map((e) => e.at).sort()).toEqual([...evidence.keys()].sort());
    const found = [...lib.implementations.values()].flatMap(hints);
    for (const { rule, at } of expected) {
      expect(
        found.filter((s) => s.rule === rule && s.at === at),
        at,
      ).toMatchObject([{ suggest: expect.stringMatching(evidence.get(at)!) }]);
    }
  });

  it("keeps a named part for another use only when it is not already split off", () => {
    const input = {
      id: "roots",
      kind: "input",
      product: productId("onion-yellow"),
      prep: "greens only; save the bulbs for another use",
    };
    const i = impl([input, op("last", ["roots"])]);
    expect(hints(i)).toMatchObject([
      { rule: "hidden-byproduct", at: "t/roots", suggest: expect.stringContaining("bulbs") },
    ]);
    expect(rules(i)).toEqual([]);
    for (const prep of [
      "greens only; do not save the bulbs for another use",
      "greens only; discard the bulbs",
      "save the bulbs until later",
    ])
      expect(hints(impl([{ ...input, prep }]))).toEqual([]);
    expect(hints(impl([input, op("last", ["roots"], { out: { greens: {}, bulbs: {} } })]))).toEqual([]);
    expect(refactorSuggestions(i, lib, { techniques: new Map() })).toEqual([]);
  });

  it("preserves an overnight preparation without guessing a duration or pin", () => {
    const i = impl([
      { id: "meat", kind: "input", product: productId("chicken-breast-skin-on"), prep: "dry-brined overnight" },
    ]);
    expect(hints(i)).toMatchObject([
      {
        rule: "hidden-sub-recipe",
        technique: techniqueId("brine"),
        suggest: expect.stringMatching(/dry-brined overnight.*make-ahead/),
      },
    ]);
    expect(hints(i)[0]).not.toHaveProperty("patch");
  });

  it("requires the fitted shell to bake before filling, and gelatin to have a choice of stocks", () => {
    const pie = recipe("apple-pie-pecan-bourbon-caramel");
    const filled = {
      ...pie,
      nodes: pie.nodes.map((n) => (n.id === "bake_edge" ? { ...n, in: ["weigh_down", "cook_apples"] } : n)),
    };
    expect(hints(filled).some((s) => s.at.endsWith("/fit"))).toBe(false);
    const chicken = recipe("chicken-breasts-bourbon-mustard");
    const bought = {
      ...chicken,
      nodes: chicken.nodes.map((n) =>
        n.kind === "choice"
          ? {
              ...n,
              options: Object.fromEntries(
                Object.entries(n.options).filter(([, o]) => "select" in o && "buy" in o.select),
              ),
            }
          : n,
      ),
    };
    expect(hints(bought).some((s) => s.at.endsWith("/gelatin"))).toBe(false);
  });

  it("recognizes whole stock and gelatin draws in either spelling, excluding partial or conditional draws", () => {
    const chicken = recipe("chicken-breasts-bourbon-mustard");
    const bloom = (stock: unknown, gelatin: unknown, overrides: object = {}) =>
      hints(
        Implementation.parse({
          ...chicken,
          nodes: chicken.nodes.map((n) => (n.id === "bloom" ? { ...n, in: [stock, gelatin], ...overrides } : n)),
        }),
      ).filter((s) => s.at.endsWith("/gelatin"));
    expect(bloom({ from: "stock" }, { from: "gelatin" })).toEqual(bloom("stock", "gelatin"));
    expect(bloom("stock", { from: "gelatin", qty: "1 g" })).toEqual([]);
    expect(bloom({ from: "stock", as_needed: true }, "gelatin")).toEqual([]);
  });

  it("needs a chilled, strained output with a source of fat and no existing skim", () => {
    const stock = recipe("stock-chicken-brown-pressure-cooked");
    const byproducts = (i: Implementation) => hints(i).filter((s) => s.rule === "hidden-byproduct");
    expect(byproducts(stock)).toMatchObject([{ technique: techniqueId("skim"), postcondition: "skimmed" }]);
    expect(byproducts({ ...stock, outputs: { out: { from: "strain.stock" } } })).toEqual([]);
    const skim = op("skim", ["strain.stock"], { technique: techniqueId("skim") });
    expect(byproducts(Implementation.parse({ ...stock, nodes: [...stock.nodes, skim] }))).toEqual([]);
    const other = Implementation.parse({
      ...stock,
      nodes: [...stock.nodes, { ...water, id: "broth" }, { ...skim, in: ["broth"] }],
    });
    expect(byproducts(other)).toEqual(byproducts(stock));
    const upstream = Implementation.parse({
      ...stock,
      nodes: [...stock.nodes.map((n) => (n.id === "strain" ? { ...n, in: ["skim"] } : n)), { ...skim, in: ["vent"] }],
    });
    expect(byproducts(upstream)).toEqual([]);
    const separated = stock.nodes.map((n) =>
      n.id === "strain" && n.kind === "op" ? { ...n, out: { ...n.out, fat: {} } } : n,
    );
    expect(byproducts({ ...stock, nodes: separated })).toEqual([]);
    const unrelated = stock.nodes.map((n) => (n.id === "strain" ? { ...n, in: ["water"] } : n));
    expect(byproducts({ ...stock, nodes: unrelated })).toEqual([]);
    expect(byproducts(recipe("stock-vegetable-hearty")).map((s) => s.at)).toEqual(["stock-vegetable-hearty/leeks"]);
  });

  it("suggests the forward split only for a pinned mixture and previews canonical inlining when possible", () => {
    const source = recipe("buttermilk-from-powder");
    const child = Implementation.parse({ ...source, params: { amount: { kind: "scale", default: "1 [cup_us]" } } });
    const library = buildLibrary([
      Bundle.parse({ format: "recipe-graph/2.0", products: [...lib.products.values()], implementations: [child] }),
    ]);
    const use = {
      id: "mix",
      kind: "use",
      product: productId("buttermilk"),
      measured: "after",
      qty: "2 [cup_us]",
      select: { implementation: child.id },
    };
    const i = impl([use, op("last", ["mix"])]);
    const original = structuredClone(i);
    const [hint] = refactorSuggestions(i, library, lexicon);
    expect(hint).toMatchObject({ rule: "refactor-inline-split", patch: inlineWithLineage(i, "mix", library) });
    expect(i).toEqual(original);
    for (const unsafe of [
      impl([use, op("last", ["mix"], { text: "Add {mix}." })]),
      impl([{ ...water, id: "powder" }, use, op("last", ["mix", "powder"])]),
      Implementation.parse({ ...i, params: { powder: { kind: "state", default: "fine" } } }),
    ]) {
      const [written] = refactorSuggestions(unsafe, library, lexicon);
      expect(written).toMatchObject({ rule: "refactor-inline-split" });
      expect(written).not.toHaveProperty("patch");
    }
    expect(hints(recipe("cornbread-brown-butter")).find((s) => s.rule === "refactor-inline-split")).not.toHaveProperty(
      "patch",
    );
    for (const item of [
      { ...use, select: { buy: {} } },
      { ...use, product: productId("buttermilk-powder") },
      { ...use, select: { ...use.select, version: "sha-256:" + "0".repeat(64) } },
    ])
      expect(refactorSuggestions(impl([item]), library, lexicon)).toEqual([]);
    expect(hints(recipe("pancake-mix-basic")).some((s) => s.rule === "refactor-inline-split")).toBe(false);
  });

  it("accepts only whole unconditional powder and water draws in both edge spellings", () => {
    const parent = recipe("cornbread-brown-butter");
    const child = recipe("buttermilk-from-powder");
    const inline = (edges: unknown[]) => {
      const mixture = Implementation.parse({
        ...child,
        nodes: child.nodes.map((n) => (n.kind === "op" ? { ...n, in: edges } : n)),
      });
      const library = buildLibrary([
        Bundle.parse({ format: "recipe-graph/2.0", products: [...lib.products.values()], implementations: [mixture] }),
      ]);
      return refactorSuggestions(parent, library, lexicon).filter((s) => s.rule === "refactor-inline-split");
    };
    expect(inline([{ from: "powder" }, { from: "water" }])).toEqual(inline(["powder", "water"]));
    for (const details of [
      { qty: "1 g" },
      { as_needed: true },
      { requires: { temp: "cold" } },
      { interject: { at: "1 s" } },
    ])
      expect(inline(["powder", { from: "water", ...details }])).toEqual([]);
  });

  it("uses the declared subtype direction when the note names a Product", () => {
    const child = impl([{ id: "stock", kind: "input", product: productId("stock-chicken") }, op("last", ["stock"])]);
    const library = buildLibrary([
      Bundle.parse({
        format: "recipe-graph/2.0",
        products: [...lib.products.values(), { id: productId("p"), name: "meal", slug: "meal" }],
        implementations: [child],
      }),
    ]);
    const use = {
      id: "soup",
      kind: "use",
      qty: "1 g",
      measured: "after",
      product: productId("p"),
      select: { implementation: child.id },
    };
    const suggestions = (note: string) =>
      refactorSuggestions(Implementation.parse({ ...impl([{ ...use, note }]), id: "parent" }), library, lexicon);
    expect(suggestions("stock-chicken-brown")).toMatchObject([
      { rule: "child-input-narrowing", at: "parent/soup", suggest: expect.stringContaining("brown chicken stock") },
    ]);
    expect(suggestions("stock-chicken")).toEqual([]);
    expect(suggestions("stock-beef")).toEqual([]);
  });

  it("requires positive evidence of a narrower child input, never a mere mention of milk", () => {
    const parent = recipe("pancakes-dairy-free");
    for (const note of [
      "use milk",
      "source: 1 cup nut milk",
      "source: no almond milk (sweetened)",
      "source: 1 cup almond milk or oat milk",
    ]) {
      const i = { ...parent, nodes: parent.nodes.map((n) => (n.kind === "use" ? { ...n, note } : n)) };
      expect(hints(i).filter((s) => s.rule === "child-input-narrowing")).toEqual([]);
    }
  });
});

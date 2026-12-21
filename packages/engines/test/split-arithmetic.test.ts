// Target: packages/engines/test/split-arithmetic.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { RULES, type Suggestion, formatSuggestion, lintImplementation, renderLint } from "../src/lint/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

const SPLIT = new Set(["split-overdraw", "partly-consumed"]);
const impl = (nodes: unknown[], outputs: Record<string, unknown> = { out: { from: "last" } }) =>
  Implementation.parse({ id: "t", produces: [{ port: "out", product: "p" }], params: {}, nodes, outputs });
/** This issue's findings only, as "<rule> <at>: <message>". */
const split = (i: Implementation) =>
  lintImplementation(i, lib)
    .filter((s) => SPLIT.has(s.rule))
    .map((s) => `${s.rule} ${s.at}: ${s.message}`);
const op = (id: string, inputs: unknown[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: "x",
  text: id,
  in: inputs,
  ...extra,
});
const oil = (qty: string) => ({ id: "oil", kind: "input", product: "oil-neutral", qty });
const take = (qty: string, more: object = {}) => ({ from: "oil", qty, ...more });

describe("split-overdraw", () => {
  it("flags measured draws that take more than an input's stated amount", () => {
    const i = impl([
      oil("10 [tbs_us]"),
      op("a", [take("4 [tbs_us]")]),
      op("b", [take("4 [tbs_us]")]),
      op("last", ["a", "b", take("4 [tbs_us]")]),
    ]);
    expect(split(i)).toEqual(["split-overdraw t/oil: measured draws take 12 tbsp (a, b, last), more than its 10 tbsp"]);
  });

  it("flags measured draws that take all of it while a step still waits for the rest (the soup's oil)", () => {
    const i = impl([
      oil("10 [tbs_us]"),
      op("a", [take("2 [tbs_us]")]),
      op("b", [take("8 [tbs_us]")]),
      op("last", ["a", "b", take("remainder")]),
    ]);
    expect(split(i)).toEqual([
      "split-overdraw t/oil: measured draws take all of its 10 tbsp (a, b), leaving nothing for last",
    ]);
  });

  it("adds draws in other units of the same dimension in the stated amount's unit", () => {
    const all = impl([
      oil("1 [cup_us]"),
      op("a", [take("8 [tbs_us]")]),
      op("b", [take("8 [tbs_us]")]),
      op("last", ["a", "b", take("remainder")]),
    ]);
    expect(split(all)).toEqual([
      "split-overdraw t/oil: measured draws take all of its 1 cup (a, b), leaving nothing for last",
    ]);
    const some = impl([
      oil("1 [cup_us]"),
      op("a", [take("8 [tbs_us]")]),
      op("b", [take("4 [tbs_us]")]),
      op("last", ["a", "b", take("remainder")]),
    ]);
    expect(split(some)).toEqual([]);
  });

  it("compares the least the draws take with the most there is, for ranges", () => {
    const over = impl([oil("2-3 [tbs_us]"), op("a", [take("2 [tbs_us]")]), op("last", ["a", take("2 [tbs_us]")])]);
    expect(split(over)).toEqual(["split-overdraw t/oil: measured draws take 4 tbsp (a, last), more than its 2–3 tbsp"]);
    const fits = impl([oil("2-3 [tbs_us]"), op("a", [take("1-2 [tbs_us]")]), op("last", ["a", take("remainder")])]);
    expect(split(fits)).toEqual([]);
    // 2½ tbsp is more than the least there is (2) but not the most (3): not an overdraw.
    const within = impl([oil("2-3 [tbs_us]"), op("a", [take("1 [tbs_us]")]), op("last", ["a", take("3/2 [tbs_us]")])]);
    expect(split(within)).toEqual([]);
  });

  it("doesn't count an as-needed draw or an Implementation output as waiting for the rest", () => {
    const asNeeded = impl([
      oil("10 [tbs_us]"),
      op("a", [take("10 [tbs_us]")]),
      op("last", ["a", take("remainder", { as_needed: true })]),
    ]);
    expect(split(asNeeded)).toEqual([]);
    // The gazpacho's mayonnaise: the parent draws its whole demand, and the leftover output is the child's extra.
    const mayo = {
      id: "mayo",
      kind: "use",
      product: "mayonnaise",
      qty: "40 g",
      measured: "after",
      select: { buy: {} },
    };
    const leftover = impl([mayo, op("last", [{ from: "mayo", qty: "40 g" }])], {
      out: { from: "last" },
      mayo_left: { from: "mayo" },
    });
    expect(split(leftover)).toEqual([]);
  });

  it("skips amounts it can't compare exactly: other dimensions, '~', rates, compound amounts, and % shares", () => {
    const butter = (qty: string) => ({ id: "oil", kind: "input", product: "butter-unsalted", qty });
    const cases = [
      // 300 g of butter is more than 1 cup (227 g), but only through an approximate fact.
      impl([butter("1 [cup_us]"), op("last", [take("300 g")])]),
      impl([oil("~10 [tbs_us]"), op("last", [take("12 [tbs_us]")])]),
      impl([oil("1 [tbs_us] per {guest}"), op("last", [take("2 [tbs_us] per {guest}")])]),
      impl([oil("1 [cup_us] + 2 [tbs_us]"), op("last", [take("2 [cup_us]")])]),
      impl([oil("750 g"), op("a", [take("50 %")]), op("last", ["a", take("60 %")])]),
    ];
    for (const i of cases) expect(split(i)).toEqual([]);
  });
});

describe("partly-consumed", () => {
  const dough = {
    id: "dough",
    kind: "use",
    product: "pie-dough",
    qty: "2 {crust}",
    measured: "after",
    select: { buy: {} },
  };

  it("flags a use whose measured draws take less than its demand (Apple-Pecan's '1 recipe' rolling one crust)", () => {
    const i = impl([dough, op("last", [{ from: "dough", qty: "1 {crust}" }])]);
    expect(split(i)).toEqual([
      'partly-consumed t/dough: measured draws take only 1 crust of its 2 crusts (last), and nothing takes the rest: draw it with "remainder", discard it, or keep it as an output',
    ]);
  });

  it("flags an input the same way", () => {
    const eggs = { id: "eggs", kind: "input", product: "egg", qty: "5" };
    const i = impl([eggs, op("last", [{ from: "eggs", qty: "3" }])]);
    expect(split(i)).toEqual([
      'partly-consumed t/eggs: measured draws take only 3 of its 5 (last), and nothing takes the rest: draw it with "remainder", discard it, or keep it as an output',
    ]);
  });

  it("is satisfied by anything that takes the rest: a remainder draw, an as-needed draw, a discard, or an output", () => {
    const one = { from: "dough", qty: "1 {crust}" };
    const cases = [
      impl([dough, op("a", [one]), op("last", ["a", { from: "dough", qty: "remainder" }])]),
      impl([dough, op("a", [one]), op("last", ["a", { from: "dough", qty: "remainder", as_needed: true }])]),
      impl([dough, op("last", [one]), { id: "toss", kind: "discard", in: [{ from: "dough", qty: "remainder" }] }]),
      impl([dough, op("last", [one])], { out: { from: "last" }, spare: { from: "dough" } }),
    ];
    for (const i of cases) expect(split(i)).toEqual([]);
  });

  it("compares the most the draws take with the least there is, for ranges", () => {
    const i = impl([dough, op("last", [{ from: "dough", qty: "1-2 {crust}" }])]);
    expect(split(i)).toEqual([]);
  });
});

describe("split arithmetic on the fixtures", () => {
  it("flags the soup's oil, and nothing else", () => {
    const found = [...lib.implementations.values()].sort((a, b) => a.id.localeCompare(b.id)).flatMap((i) => split(i));
    expect(found).toEqual([
      "split-overdraw soup-roasted-broccoli-buttermilk/oil: measured draws take all of its 10 tbsp (toss, heat_oil, puree, season_seeds), leaving nothing for dress",
    ]);
  });

  it("registers both rules as warnings, after the existing ones", () => {
    expect(RULES.map((r) => `${r.id} ${r.severity}`)).toEqual([
      "double-use error",
      "impossible-control error",
      "unconsumed-port warning",
      "unconsumed-rest warning",
      "equivalent-mismatch warning",
      "split-overdraw warning",
      "partly-consumed warning",
      "oven-temperature-missing warning",
    ]);
  });
});

describe("pnpm hon lint output", () => {
  const finding = (rule: string, at: string, message: string): Suggestion => ({
    rule,
    severity: "warning",
    at,
    message,
  });

  it("formats one finding as a line, marked when a fixture records it", () => {
    const s = finding("split-overdraw", "soup/oil", "too much");
    expect(formatSuggestion(s)).toBe("warning split-overdraw soup/oil: too much");
    expect(formatSuggestion(s, true)).toBe(
      "warning split-overdraw soup/oil: too much (expected: recorded in expect.lint)",
    );
  });

  it("groups findings by recipe in the order given, leaving out recipes with none", () => {
    const text = renderLint(
      [
        { impl: "soup", found: [finding("split-overdraw", "soup/oil", "too much")] },
        { impl: "bread", found: [] },
        {
          impl: "stock",
          found: [finding("unconsumed-port", "stock/strain.solids", "nothing takes it"), finding("x", "stock/y", "z")],
        },
      ],
      new Set(["unconsumed-port stock/strain.solids"]),
    );
    expect(text).toBe(
      [
        "soup",
        "  warning split-overdraw soup/oil: too much",
        "",
        "stock",
        "  warning unconsumed-port stock/strain.solids: nothing takes it (expected: recorded in expect.lint)",
        "  warning x stock/y: z",
      ].join("\n"),
    );
  });

  it("says so when there is nothing to report", () => {
    expect(renderLint([])).toBe("no lint findings");
    expect(renderLint([{ impl: "bread", found: [] }])).toBe("no lint findings");
  });
});

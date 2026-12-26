import type * as Fs from "node:fs";
import { join } from "node:path";
import { FORMAT, Implementation, parseQuantity } from "@honestonions/recipe-schema";
import { expect, it, vi } from "vitest";
import { buildLibrary, expand, graphIssues } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";
import { renderExpansion, renderImplementation, renderShopping } from "../src/render/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const recipe = Implementation.parse({
  id: "lemon-salt",
  produces: [{ port: "out", product: "lemon-salt" }],
  params: { batch: { kind: "scale", default: "1 {batch}" } },
  nodes: [
    {
      id: "lemon",
      kind: "input",
      product: "lemon",
      qty: "~1 {lemon}",
      measured: "before",
      prep: "zest",
      equivalent: { qty: "2 [tsp_us]", measured: "after" },
    },
    { id: "salt", kind: "input", product: "salt", qty: "3 g", scaling: "fixed", equivalent: { qty: "~1/2 [tsp_us]" } },
    { id: "mix", kind: "op", technique: "mix", in: ["lemon", "salt"], text: "Mix {lemon} with the salt." },
  ],
  outputs: { out: { from: "mix" } },
});
const lib = buildLibrary([
  {
    format: FORMAT,
    products: [{ id: "lemon", name: "lemon", round_to: "1 {lemon}" }],
    implementations: [recipe],
  },
]);
const batches = (batch: string) => expand(lib, recipe.id, { params: { batch } });

it("scales the source's measure alongside the purchase amount, leaving fixed amounts and the recipe alone", () => {
  const two = batches("2 {batch}");
  expect(two.issues).toEqual([]);
  expect(two.nodes).toMatchObject([
    {
      path: "lemon",
      qty: parseQuantity("~2 {lemon}"),
      equivalent: { qty: parseQuantity("4 [tsp_us]"), measured: "after" },
    },
    { path: "salt", qty: parseQuantity("3 g"), equivalent: { qty: parseQuantity("~1/2 [tsp_us]") } },
    { path: "mix" },
  ]);
  expect(recipe.nodes[0]).toMatchObject({ qty: "~1 {lemon}", equivalent: { qty: "2 [tsp_us]" } });
});

it("scales the zest before rounding up to a whole lemon", () => {
  const half = batches("1/2 {batch}");
  expect(half.nodes[0]).toMatchObject({
    exact: parseQuantity("~1/2 {lemon}"),
    qty: parseQuantity("1 {lemon}"),
    equivalent: { qty: parseQuantity("1 [tsp_us]") },
  });
  expect(renderExpansion(half, lib)).toContain("1 lemon (1 tsp zest)");
});

it("shows both amounts on cards, in step text, and on input lines even without a placeholder", () => {
  const card = renderImplementation(recipe, lib);
  expect(card).toContain("- about 1 lemon (2 tsp zest)");
  expect(card).toContain("- 3 g salt (about ½ tsp)");
  expect(renderExpansion(expand(lib, recipe.id), lib)).toContain("Mix about 1 lemon (2 tsp zest) with the salt.");
  const text = renderExpansion(batches("2 {batch}"), lib);
  expect(text).toContain("Mix about 2 lemons (4 tsp zest) with the salt.");
  expect(text).toContain("← about 2 lemons (4 tsp zest), 3 g salt (about ½ tsp)");
});

it("shops only for the primary amounts in totals and individual contributions", () => {
  const list = shoppingList(batches("2 {batch}"), lib);
  expect(list.lines).toEqual([
    { product: "lemon", totals: ["2 lemons"], parts: [{ path: "lemon", qty: "about 2 lemons" }], unquantified: [] },
    { product: "salt", totals: ["3 g"], parts: [{ path: "salt", qty: "3 g" }], unquantified: [] },
  ]);
  expect(renderShopping(list, lib)).not.toContain("tsp");
});

it("shows an input passed straight to the output when its only step is omitted", () => {
  const sage = Implementation.parse({
    ...recipe,
    id: "chopped-sage",
    nodes: [
      { id: "sage_sprigs", kind: "input", product: "sage_sprigs", qty: "1 {sprig}", equivalent: { qty: "1/2 g" } },
      { id: "chop", kind: "op", technique: "chop", in: ["sage_sprigs"], text: "Chop.", optional: true },
    ],
    outputs: { out: { from: "chop" } },
  });
  const library = buildLibrary([{ format: FORMAT, implementations: [sage] }]);
  const params = { batch: "2 {batch}" };
  const omitted = expand(library, sage.id, { params });
  expect(omitted.outputs).toEqual({ out: "sage_sprigs" });
  expect(renderExpansion(omitted, library)).toContain("2 sage_sprigs (1 g)");
  const shown = renderExpansion(expand(library, sage.id, { params, includeOptional: true }), library);
  expect(shown).toContain("← 2 sage_sprigs (1 g)");
  expect(shown.match(/2 sage_sprigs \(1 g\)/g)).toHaveLength(1);
});

it("displays equivalent pinches as teaspoons only through the Product's own conversion facts", () => {
  const seasoning = Implementation.parse({
    ...recipe,
    nodes: [
      { id: "salt", kind: "input", product: "salt", qty: "1 g", equivalent: { qty: "2 {pinch}" } },
      { id: "pepper", kind: "input", product: "pepper", qty: "1 g", equivalent: { qty: "2 {pinch}" } },
      { id: "mix", kind: "op", technique: "mix", in: ["salt", "pepper"], text: "Mix {salt} and {pepper}." },
    ],
  });
  const library = buildLibrary([
    {
      format: FORMAT,
      products: [{ id: "salt", name: "salt", conversions: [{ qty: "1 {pinch}", equals: "1/16 [tsp_us]" }] }],
      implementations: [seasoning],
    },
  ]);
  expect(renderImplementation(seasoning, library)).toContain("1 g salt (2 pinches)");
  const two = expand(library, seasoning.id, { params: { batch: "2 {batch}" } });
  expect(renderExpansion(two, library)).toContain("Mix 2 g salt (about ¼ tsp) and 2 g pepper (4 pinches).");
  expect(two.nodes[0]).toMatchObject({ equivalent: { qty: parseQuantity("4 {pinch}") } });
});

const menu = Implementation.parse({
  id: "menu",
  produces: [{ port: "out", product: "drink" }],
  params: {
    guests: { kind: "scale", default: "2 {guest}" },
    sugar: { kind: "quantity", default: "10 g" },
    batch: { kind: "scale", default: "1 {batch}" },
  },
  nodes: [
    {
      id: "juice",
      kind: "input",
      product: "juice",
      qty: "1 [cup_us] per {guest}",
      equivalent: { qty: "4 {orange}", measured: "before" },
    },
    { id: "sugar", kind: "input", product: "sugar", qty: "$sugar", equivalent: { qty: "2 [tsp_us]" } },
    { id: "salt", kind: "input", product: "salt", qty: "1 g", equivalent: { qty: "3 g" } },
    {
      id: "mix",
      kind: "op",
      technique: "mix",
      in: ["juice", "sugar", "salt"],
      text: "Mix {juice} with {sugar} and {salt}.",
    },
  ],
  outputs: { out: { from: "mix" } },
});
const bundle = { format: FORMAT, implementations: [menu] };
const menuLib = buildLibrary([bundle]);

it("scales the rate and parameter equivalents by each parameter's change from its own default", () => {
  const params = { guests: "4 {guest}", sugar: "30 g", batch: "5 {batch}" };
  const exp = expand(menuLib, menu.id, { params });
  expect(exp.issues).toEqual([]);
  expect(exp.nodes).toMatchObject([
    { path: "juice", qty: parseQuantity("4 [cup_us]"), equivalent: { qty: parseQuantity("8 {orange}") } },
    { path: "sugar", qty: parseQuantity("30 g"), equivalent: { qty: parseQuantity("6 [tsp_us]") } },
    { path: "salt", qty: parseQuantity("5 g"), equivalent: { qty: parseQuantity("15 g") } },
    { path: "mix" },
  ]);
});

it("keeps mismatch warnings, missing rate parameters and bad quantity diagnostics", () => {
  expect(graphIssues(menu)).toEqual([]);
  expect(graphIssues({ ...menu, params: { sugar: menu.params["sugar"]! } })).toContain(
    "menu/juice: 1 [cup_us] per {guest}: no param counted in {guest}",
  );
  const bad = (qty: string, equivalent: string): Implementation => ({
    ...menu,
    nodes: [{ kind: "input", id: "juice", product: "juice", qty, equivalent: { qty: equivalent } }],
  });
  expect(() => lintImplementation(bad("lots per {guest}", "1 g"), menuLib)).toThrow('bad quantity "lots per {guest}"');
  expect(() => lintImplementation(bad("1 g", "lots"), menuLib)).toThrow('bad quantity "lots"');
  expect(() => lintImplementation(bad("1 g per {guest}", "lots"), menuLib)).toThrow('bad quantity "lots"');
  expect(lintImplementation(menu, menuLib)).toMatchObject([
    { rule: "equivalent-mismatch", severity: "warning", at: "menu/salt" },
  ]);
});

// Run the CLI entry point in process with an in-memory fixture. Reference data and all checks are real.
it.each(["show", "expand"])("hon %s lints and renders a per-guest rate with a source equivalent", async (command) => {
  const dir = join(import.meta.dirname, "issue-562");
  vi.resetModules();
  vi.doMock("node:fs", async (original) => {
    const fs = await original<typeof Fs>();
    return {
      ...fs,
      readdirSync: (path: string) => (path === dir ? ["menu.json"] : fs.readdirSync(path)),
      readFileSync: (path: string, encoding: BufferEncoding) =>
        path === join(dir, "menu.json") ? JSON.stringify(bundle) : fs.readFileSync(path, encoding),
    };
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const { argv, exitCode } = process;
  try {
    process.argv = [
      ...argv.slice(0, 2),
      command,
      menu.id,
      "--fixtures",
      dir,
      "--reference",
      join(import.meta.dirname, "../../reference-data"),
    ];
    if (command === "expand") process.argv.push("--set", "guests=4 {guest}");
    await import("../src/cli.ts");
    expect(process.exitCode).toBe(0);
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("warning equivalent-mismatch menu/salt");
    if (command === "show") expect(output).toContain("1 cup per guest juice (4 oranges before prep)");
    else {
      expect(output).toContain("Mix 4 cups juice (8 oranges before prep) with 20 g sugar (4 tsp) and 2 g salt (6 g).");
      expect(output).toContain("shopping list:\n  - juice: 4 cups\n  - salt: 2 g\n  - sugar: 20 g");
    }
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    log.mockRestore();
    vi.doUnmock("node:fs");
  }
});

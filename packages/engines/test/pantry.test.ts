import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Bundle, FORMAT, parseQuantity } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { type PantryEntry, type ShoppingCook, shoppingList, shoppingListForCooks } from "../src/scale/index.ts";

interface CaseOptions {
  readonly amounts?: readonly string[];
  readonly purchaseUnits?: readonly string[];
  readonly conversions?: readonly { qty: string; equals: string }[];
  readonly optional?: boolean;
}

function setup({ amounts = ["2 {egg}"], purchaseUnits = [], conversions = [], optional = false }: CaseOptions = {}) {
  const inputs = amounts.map((qty, i) => ({
    id: `part${i}`,
    kind: "input",
    product: productId("egg"),
    qty,
  }));
  const extra = optional
    ? [
        {
          id: "extra",
          kind: "choice",
          default: "omit",
          options: {
            omit: { inline: [], result: { absent: true } },
            include: { product: productId("egg"), qty: "3 {egg}" },
          },
        },
      ]
    : [];
  const crush = {
    id: "crush",
    kind: "op",
    technique: techniqueId("crush"),
    text: "Crush.",
    in: [...inputs, ...extra].map((n) => (n.id === "extra" ? { from: n.id, accepts_absence: true } : n.id)),
  };

  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      {
        id: productId("egg"),
        slug: "egg",
        name: "Egg",
        ...(purchaseUnits.length ? { purchase_units: purchaseUnits } : {}),
        ...(conversions.length ? { conversions } : {}),
      },
      { id: productId("mixture"), slug: "mixture", name: "Mixture" },
    ],
    implementations: [
      {
        id: "egg-mixture",
        produces: [{ port: "out", product: productId("mixture") }],
        params: {},
        nodes: [...inputs, ...extra, crush],
        outputs: { out: { from: "crush" } },
      },
    ],
  });

  const lib = buildLibrary([bundle]);
  const exp = expand(lib, "egg-mixture");
  expect(lib.issues).toEqual([]);
  expect(exp.issues).toEqual([]);

  const one: ShoppingCook[] = [{ cook: "first", exp }];
  const two: ShoppingCook[] = [...one, { cook: "second", exp }];
  return { lib, exp, one, two };
}

function stock(qty: string, product = "egg"): PantryEntry {
  return { product: productId(product), qty: parseQuantity(qty) };
}

function term(qty: string) {
  const [result] = parseQuantity(qty).terms;
  if (!result) throw new Error(`Expected one term in ${qty}`);
  return result;
}

const carton = { qty: "1 {carton}", equals: "6 {egg}" };
const weight = { qty: "1 {egg}", equals: "50 g" };

describe("shopping with an explicitly supplied pantry (#646)", () => {
  it("combines two Cooks before spending three eggs and rounding the remaining egg to a carton", () => {
    const { lib, two } = setup({
      purchaseUnits: ["{carton}"],
      conversions: [carton],
    });
    const result = shoppingListForCooks(two, lib, [stock("3 {egg}")]);

    expect(result.balances).toHaveLength(1);
    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("4 {egg}"),
        used: term("3 {egg}"),
        need: term("1 {egg}"),
      },
    ]);
    expect(result.balances[0]?.contributions).toEqual([
      { cook: "first", path: "part0", qty: parseQuantity("2 {egg}") },
      { cook: "second", path: "part0", qty: parseQuantity("2 {egg}") },
    ]);
    expect(result.balances[0]?.purchases).toMatchObject([
      {
        need: term("~1/6 {carton}"),
        buy: term("1 {carton}"),
        surplus: term("~5/6 {carton}"),
      },
    ]);
    expect(result.list.lines[0]?.parts).toEqual([
      { path: "part0", qty: "2 eggs" },
      { path: "part0", qty: "2 eggs" },
    ]);
    expect(result.remaining).toEqual([]);
  });

  it("adds batch requirements to an explicit input for the same Product before rounding purchases", () => {
    const { lib, exp } = setup({ purchaseUnits: ["{carton}"], conversions: [carton] });
    const requirement = {
      product: productId("egg"),
      measured: "after" as const,
      demand: parseQuantity("2 {egg}"),
      items: ["mortar"],
      usableCapacity: parseQuantity("1 {egg}"),
      perBatch: [stock("1 {egg}")],
    };
    const capacity = new Map([["crush", requirement]]);
    const result = shoppingListForCooks([{ cook: "first", exp, capacity }], lib, [stock("1 {egg}")]);
    expect(result.balances[0]?.contributions).toEqual([
      { cook: "first", path: "part0", qty: parseQuantity("2 {egg}") },
      { cook: "first", path: "crush", qty: parseQuantity("2 {egg}") },
    ]);
    expect(result.balances[0]?.purchases).toMatchObject([
      { need: term("~1/2 {carton}"), buy: term("1 {carton}"), surplus: term("~1/2 {carton}") },
    ]);
  });

  it("preserves the existing shopping list when the pantry is omitted or empty", () => {
    const { lib, exp, one } = setup({
      amounts: ["1/2 kg", "250 g"],
      purchaseUnits: ["kg"],
    });
    const original = shoppingList(exp, lib);

    expect(original.lines[0]?.totals).toEqual(["1 kg (need ¾)"]);
    expect(shoppingListForCooks(one, lib).list).toEqual(original);
    expect(shoppingListForCooks(one, lib, []).list).toEqual(original);
    expect(shoppingListForCooks(one).list).toEqual(shoppingList(exp));
    expect(shoppingListForCooks(one, lib).remaining).toEqual([]);
  });

  it("keeps the full demand with zero stock", () => {
    const { lib, two } = setup();
    const result = shoppingListForCooks(two, lib, [stock("0 {egg}")]);

    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("4 {egg}"),
        used: term("0 {egg}"),
        need: term("4 {egg}"),
      },
    ]);
    expect(result.list.lines[0]?.totals).toEqual(["4 eggs"]);
    expect(result.remaining).toEqual([]);
  });

  it("spends partial stock once across both Cooks", () => {
    const { lib, two } = setup();
    const result = shoppingListForCooks(two, lib, [stock("1 {egg}")]);

    expect(result.list.lines[0]?.totals).toEqual(["3 eggs"]);
    expect(result.balances[0]?.measures[0]?.used).toEqual(term("1 {egg}"));
    expect(result.balances[0]?.purchases[0]?.surplus).toEqual(term("0 {egg}"));
    expect(result.remaining).toEqual([]);
  });

  it("makes no purchase when stock exactly covers demand", () => {
    const { lib, two } = setup({ purchaseUnits: ["{carton}"], conversions: [carton] });
    const result = shoppingListForCooks(two, lib, [stock("4 {egg}")]);

    expect(result.list.lines[0]?.totals).toEqual([]);
    expect(result.balances[0]?.measures[0]?.need).toEqual(term("0 {egg}"));
    expect(result.balances[0]?.purchases).toEqual([]);
    expect(result.remaining).toEqual([]);
  });

  it("keeps excess pantry stock separate from purchase surplus", () => {
    const { lib, two } = setup({ purchaseUnits: ["{carton}"], conversions: [carton] });
    const pantry = [stock("7 {egg}")];
    const result = shoppingListForCooks(two, lib, pantry);

    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("4 {egg}"),
        used: term("4 {egg}"),
        need: term("0 {egg}"),
      },
    ]);
    expect(result.balances[0]?.purchases).toEqual([]);
    expect(result.remaining).toEqual([stock("3 {egg}")]);
    expect(pantry).toEqual([stock("7 {egg}")]);
    expect(shoppingListForCooks(two, lib, pantry)).toEqual(result);
  });

  it("sums compound demand and compound pantry quantities exactly before purchase rounding", () => {
    const { lib, one } = setup({
      amounts: ["1 kg + 250 g"],
      purchaseUnits: ["kg"],
    });
    const result = shoppingListForCooks(one, lib, [stock("250 g + 1/4 kg")]);

    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("5/4 kg"),
        used: term("1/2 kg"),
        need: term("3/4 kg"),
      },
    ]);
    expect(result.balances[0]?.purchases).toEqual([
      {
        total: "1 kg (need ¾)",
        need: term("3/4 kg"),
        buy: term("1 kg"),
        surplus: term("1/4 kg"),
      },
    ]);
    expect(result.remaining).toEqual([]);
  });

  it("sums fractional contributions across Cooks without kitchen rounding", () => {
    const { lib, two } = setup({ amounts: ["1/3 {egg} + 1/6 {egg}"] });
    const result = shoppingListForCooks(two, lib, [stock("1/7 {egg} + 2/7 {egg}")]);

    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("1 {egg}"),
        used: term("3/7 {egg}"),
        need: term("4/7 {egg}"),
      },
    ]);
    expect(result.balances[0]?.purchases[0]?.surplus).toEqual(term("3/7 {egg}"));
    expect(result.remaining).toEqual([]);
  });

  it("uses a Product fact to deduct stock and preserves its exact remainder in the source unit", () => {
    const { lib, one } = setup({ conversions: [weight] });
    const result = shoppingListForCooks(one, lib, [stock("125 g")]);

    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("2 {egg}"),
        used: term("~2 {egg}"),
        need: term("0 {egg}"),
      },
    ]);
    expect(result.remaining).toEqual([stock("25 g")]);
    expect(result.balances[0]?.purchases).toEqual([]);
  });

  it("uses canonical two-fact conversion for a partially spent carton", () => {
    const { lib, one } = setup({
      amounts: ["125 g"],
      conversions: [carton, weight],
    });
    const result = shoppingListForCooks(one, lib, [stock("1 {carton}")]);

    expect(result.balances[0]?.measures[0]?.used).toEqual(term("~125 g"));
    expect(result.remaining).toEqual([stock("7/12 {carton}")]);
    expect(result.list.lines[0]?.totals).toEqual([]);
  });

  it("spends matching measures first and cannot spend the same stock again through a fact", () => {
    const { lib, one } = setup({
      amounts: ["100 g", "2 {egg}"],
      conversions: [weight],
    });
    const result = shoppingListForCooks(one, lib, [stock("3 {egg}")]);

    expect(result.balances[0]?.measures).toEqual([
      {
        demand: term("100 g"),
        used: term("~50 g"),
        need: term("~50 g"),
      },
      {
        demand: term("2 {egg}"),
        used: term("2 {egg}"),
        need: term("0 {egg}"),
      },
    ]);
    expect(result.balances[0]?.purchases).toMatchObject([
      { need: term("~50 g"), buy: term("50 g"), surplus: term("~0 g") },
    ]);
    expect(result.remaining).toEqual([]);
  });

  it("leaves incompatible measures and other Products' stock untouched", () => {
    const { lib, one } = setup({ amounts: ["2 {egg}", "100 g"] });
    const pantry = [stock("1 {egg}"), stock("1 {bag}"), stock("2 {egg}", "other")];
    const result = shoppingListForCooks(one, lib, pantry);

    expect(result.list.lines[0]?.totals).toEqual(["1 egg", "100 g"]);
    expect(result.remaining).toEqual([stock("1 {bag}"), stock("2 {egg}", "other")]);
    expect(result.balances[0]?.measures[1]?.used).toEqual(term("0 g"));
  });

  it("retains an incompatible term of an otherwise exact compound balance", () => {
    const { lib, one } = setup();
    const result = shoppingListForCooks(one, lib, [stock("1 {egg} + 3 {bag}")]);

    expect(result.list.lines[0]?.totals).toEqual(["1 egg"]);
    expect(result.remaining).toEqual([stock("3 {bag}")]);
  });

  it.each(["~2 {egg}", "1-3 {egg}", ">=2 {egg}", "<=2 {egg}", "20 Cel", "1 {egg} + ~1 {egg}"])(
    "leaves unusable pantry entry %s separate",
    (qty) => {
      const { lib, one, exp } = setup();
      const pantry = [stock(qty)];
      const result = shoppingListForCooks(one, lib, pantry);

      expect(result.list).toEqual(shoppingList(exp, lib));
      expect(result.balances[0]?.measures[0]?.used).toEqual(term("0 {egg}"));
      expect(result.remaining).toEqual(pantry);
    },
  );

  it("keeps inexact demand out of exact pantry deductions", () => {
    const { lib, one, exp } = setup({ amounts: ["1-3 {egg}"] });
    const result = shoppingListForCooks(one, lib, [stock("2 {egg}")]);

    expect(result.list).toEqual(shoppingList(exp, lib));
    expect(result.list.lines[0]?.totals).toEqual(["3 eggs (need 1–3)"]);
    expect(result.balances[0]?.measures).toEqual([]);
    expect(result.remaining).toEqual([stock("2 {egg}")]);
  });

  it("excludes omitted optional inputs from each Cook's demand and pantry deductions", () => {
    const { lib, two } = setup({ optional: true });
    const result = shoppingListForCooks(two, lib, [stock("5 {egg}")]);

    expect(result.balances[0]?.contributions).toHaveLength(2);
    expect(result.balances[0]?.measures[0]?.demand).toEqual(term("4 {egg}"));
    expect(result.remaining).toEqual([stock("1 {egg}")]);
    expect(result.balances[0]?.purchases).toEqual([]);
  });

  it("keeps all stock when there are no Cooks", () => {
    const { lib } = setup();
    const pantry = [stock("3 {egg}"), stock("100 g")];

    expect(shoppingListForCooks([], lib, pantry)).toEqual({
      list: { lines: [] },
      balances: [],
      remaining: pantry,
    });
  });
});

import { productId, techniqueId } from "./references.ts";
import { Bundle, FORMAT, convertQuantity, parseQuantity } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, conversionsOf, expand } from "../src/core/index.ts";

const cup = "1 [cup_us]";
const densities = [
  { state: { cut: "chopped", doneness: "sweated" }, qty: cup, equals: "130 g" },
  { state: { cut: "chopped" }, qty: cup, equals: "160 g" },
  { state: { cut: "minced" }, qty: cup, equals: "180 g" },
];
const facts = new Map([[productId("onion"), densities]]);
const onion = {
  id: productId("onion"),
  slug: "onion",
  name: "Onion",
  state: { cut: { values: ["diced", "chopped", "minced"] }, doneness: { values: ["raw", "sweated"] } },
  conversions: [{ qty: cup, equals: "150 g" }],
};

const yellow = { id: productId("yellow"), slug: "yellow", name: "Yellow onion", is_a: [productId("onion")] };

function meal(
  cut?: string | string[],
  options: {
    override?: boolean;
    noDefault?: boolean;
    fixed?: "with-param" | "without-param";
    outputCuts?: string[];
    shared?: boolean;
    subtype?: true | "sweet-yellow";
    yellowCuts?: string[];
    paramProduct?: string;
    step?: string;
  } = {},
) {
  const bundle = Bundle.parse({
    format: FORMAT,
    products: [
      { ...onion, conversions: options.noDefault ? [] : onion.conversions },
      { ...yellow, ...(options.yellowCuts && { state: { cut: { values: options.yellowCuts } } }) },
      { id: productId("sweet-yellow"), slug: "sweet-yellow", name: "Sweet yellow onion", is_a: [yellow.id] },
    ],
    implementations: [
      {
        id: "prep",
        produces: options.subtype
          ? [{ port: "out", product: options.subtype === true ? yellow.id : productId(options.subtype) }]
          : [
              {
                port: "out",
                product: productId("onion"),
                state: { cut: options.outputCuts ?? (options.fixed ? "minced" : "$finish") },
              },
            ],
        params: {
          mass: { kind: "scale", default: "100 g" },
          ...(options.fixed !== "without-param" && {
            finish: { kind: "state", of: `${productId(options.paramProduct ?? "onion")}.cut`, default: "chopped" },
          }),
        },
        nodes: [
          { id: "raw", kind: "input", product: productId("onion"), qty: "100 g" },
          ...(options.outputCuts
            ? [
                {
                  id: "mince",
                  kind: "op",
                  technique: techniqueId("mince"),
                  in: ["raw"],
                  text: "Cut the onion until {finish}.",
                },
              ]
            : []),
        ],
        outputs: {
          out: {
            from: options.outputCuts ? "mince" : "raw",
            conversions: options.override ? [{ qty: cup, equals: "170 g" }] : [],
          },
        },
      },
      {
        id: "meal",
        produces: [{ port: "out", product: productId("onion") }],
        params: {},
        nodes: (options.shared ? ["onions", "more"] : ["onions"]).map((id) => ({
          id,
          kind: "use",
          product: productId("onion"),
          qty: cup,
          measured: "after",
          step: options.step,
          state: cut ? { cut } : {},
          select: { implementation: "prep" },
        })),
        outputs: { out: { from: "onions" } },
      },
    ],
  });
  const lib = buildLibrary([bundle], facts);
  expect(lib.issues).toEqual([]);
  return expand(lib, "meal");
}

describe("Product state conversions", () => {
  it.each([
    ["chopped", "~160 g"],
    ["minced", "~180 g"],
    ["diced", "~150 g"],
  ])("uses the measured cut for %s onion, falling back to the Product default", (cut, weight) => {
    const exp = meal(cut);
    expect(exp.issues).toEqual([]);
    expect(exp.nodes[0]?.qty).toEqual(parseQuantity(weight));
  });

  it("uses only the made state, including a child's default or fixed output", () => {
    expect(meal(["minced", "chopped"]).nodes[0]?.qty).toEqual(parseQuantity("~160 g"));
    expect(meal().nodes[0]?.qty).toEqual(parseQuantity("~160 g"));
    expect(meal(undefined, { fixed: "without-param" }).nodes[0]?.qty).toEqual(parseQuantity("~180 g"));
  });

  it("rejects a pin when the output contradicts the requested state despite a matching param", () => {
    for (const options of [{ fixed: "with-param" as const }, { outputCuts: ["minced"] }]) {
      const exp = meal("chopped", options);
      expect(exp.issues).toEqual(["onions: prep: cannot make state cut=chopped"]);
      expect(exp.nodes[0]).toMatchObject({ path: "onions", unresolved: true });
    }
    expect(meal("minced", { fixed: "with-param" }).issues).toEqual([]);
    expect(meal("minced", { fixed: "without-param" }).issues).toEqual(["onions: prep: cannot make state cut=minced"]);
  });

  it("uses the declared output alternatives for conversions and checks the chosen cut", () => {
    const minced = meal(undefined, { outputCuts: ["minced"] });
    expect(minced.nodes[0]?.qty).toEqual(parseQuantity("~180 g"));
    expect(minced.nodes[0]?.state.finish).toBe("minced");
    expect(minced.outputs.out).toBe("onions/mince");
    const options = { outputCuts: ["minced", "diced"] };
    const diced = meal(undefined, options);
    expect(diced.nodes[0]?.qty).toEqual(parseQuantity("~150 g"));
    expect(diced.nodes[0]?.state.finish).toBe("diced");
    expect(diced.outputs.out).toBe("onions/mince");
    const requested = meal("minced", options);
    expect(requested.nodes[0]?.qty).toEqual(parseQuantity("~180 g"));
    expect(requested.nodes[0]?.state.finish).toBe("minced");
    expect(meal("chopped", options).issues).toEqual(["onions: prep: cannot make state cut=chopped"]);
  });

  it("keeps the cut used for conversion when rebuilding a shared batch with a state-dependent step", () => {
    const exp = meal(undefined, { outputCuts: ["minced"], shared: true });
    expect(exp.issues).toEqual([]);
    expect(exp.batches).toHaveLength(1);
    const prefix = exp.batches[0]!.path;
    const raw = exp.nodes.find((n) => n.path === `${prefix}/raw`);
    expect(raw?.qty).toEqual(parseQuantity("~360 g"));
    expect(raw?.state.finish).toBe("minced");
    expect(exp.nodes.find((n) => n.path === `${prefix}/mince`)?.state.finish).toBe("minced");
  });

  it.each([
    [true, "yellow"],
    [true, "onion"],
    ["sweet-yellow", "yellow"],
  ] as const)("checks declarations on the selected subtype (%s) and param Product (%s)", (subtype, paramProduct) => {
    const options = { subtype, paramProduct, yellowCuts: ["diced"] };
    const exp = meal("chopped", options);
    expect(exp.issues).toEqual(["onions: prep: unknown state cut=chopped"]);
    expect(exp.nodes[0]).toMatchObject({ path: "onions", unresolved: true });
    expect(meal("diced", options).issues).toEqual([]);
  });

  it("rejects a matching param on a different Product even if the fixed output matches", () => {
    const exp = meal("minced", { fixed: "with-param", paramProduct: "yellow" });
    expect(exp.issues).toEqual(["onions: prep: cannot make state cut=minced"]);
  });

  it("uses a parent Product state param when the child makes a subtype", () => {
    const exp = meal("minced", { subtype: true });
    expect(exp.issues).toEqual([]);
    expect(exp.nodes[0]?.qty).toEqual(parseQuantity("~180 g"));
  });

  it("accepts diced yellow onion for chopped onion only when the parent lists both cuts", () => {
    // Yellow onion is a subtype. Diced comes first in the Product's order, but cut has no hierarchy.
    const chopped = meal("chopped", { subtype: true });
    const either = meal(["chopped", "diced"], { subtype: true });
    expect(chopped.selections[0]).toMatchObject({ state: { cut: "chopped" }, problems: [] });
    expect(either.selections[0]).toMatchObject({ state: { cut: "diced" }, problems: [] });
    expect(chopped.nodes[0]?.qty).toEqual(parseQuantity("~160 g"));
    expect(either.nodes[0]?.qty).toEqual(parseQuantity("~150 g"));
  });

  it("uses an explicit output conversion ahead of even a matching Product fact", () => {
    expect(meal("minced", { override: true }).nodes[0]?.qty).toEqual(parseQuantity("~170 g"));
  });

  it("keeps a demand unresolved when no conversion applies", () => {
    expect(meal("diced", { noDefault: true }).issues).toEqual([
      "onions: prep: demand 1 [cup_us] not comparable with mass 100 g",
    ]);
  });

  it("uses the same density for a step and the surplus", () => {
    expect(meal("minced", { step: "100 g" }).selections[0]?.surplus).toEqual(parseQuantity("~1/9 [cup_us]"));
  });

  it("reports invalid reference data and keeps it out of conversions", () => {
    const bundle = Bundle.parse({ format: FORMAT, products: [onion], implementations: [] });
    const lib = buildLibrary(
      [bundle],
      new Map([
        [productId("garlic"), densities],
        [
          productId("onion"),
          [
            { state: { cut: "unlisted" }, qty: cup, equals: "180 g" },
            { state: { cut: "minced" }, qty: cup, equals: "some" },
          ],
        ],
      ]),
    );
    expect(lib.issues).toEqual([
      `state conversions: unknown product ${productId("garlic")}`,
      "product onion: invalid state in conversion 1",
      "product onion: invalid quantity in state conversion 2",
    ]);
    expect(conversionsOf(lib, productId("onion"), { cut: "minced" })).toEqual(onion.conversions);
  });

  it("inherits facts, requiring every dimension to match, and takes the first applicable fact", () => {
    const bundle = Bundle.parse({
      format: FORMAT,
      products: [onion, yellow],
      implementations: [],
    });
    const lib = buildLibrary([bundle], facts);
    const weight = (state: Record<string, string>) =>
      convertQuantity(parseQuantity(cup), parseQuantity("1 g"), conversionsOf(lib, productId("yellow"), state));
    expect(weight({})).toEqual(parseQuantity("~150 g"));
    expect(weight({ cut: "chopped" })).toEqual(parseQuantity("~160 g"));
    expect(weight({ cut: "chopped", doneness: "sweated" })).toEqual(parseQuantity("~130 g"));
  });
});

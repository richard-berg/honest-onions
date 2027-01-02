// Target: packages/recipe-schema/test/canonical-form.test.ts
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  localReferenceId,
  CanonicalError,
  FORMAT,
  Implementation,
  Product,
  canonicalForm,
  canonicalProduct,
  contentId,
  implementationId,
} from "../src/index.ts";

/** Every set-like array of an Implementation, each with at least two elements, listed in canonical order. */
const full = () => ({
  id: "t",
  tags: ["dessert", "make-ahead"],
  provenance: { authored: ["notes", "time"], spans: ["a 1", "a 2"] },
  params: { n: { kind: "scale", default: "1" } },
  produces: [{ port: "out", product: localReferenceId("p", "p"), state: { peak: ["soft", "stiff"] } }],
  nodes: [
    { id: "x", kind: "input", product: localReferenceId("p", "flour"), qty: "1 [cup_us]" },
    { id: "y", kind: "input", product: localReferenceId("p", "sugar"), qty: "1 [cup_us]" },
    {
      id: "c",
      kind: "choice",
      default: "a",
      options: {
        a: {
          inputs: [
            { product: localReferenceId("p", "salt"), qty: "1" },
            { product: localReferenceId("p", "water"), qty: "1" },
          ],
        },
      },
    },
    { id: "a", kind: "op", technique: localReferenceId("t", "mix"), text: "a" },
    { id: "b", kind: "op", technique: localReferenceId("t", "mix"), text: "b" },
    {
      id: "m",
      kind: "op",
      technique: localReferenceId("t", "mix"),
      text: "m",
      in: ["x", "y"],
      after: ["a", "b"],
      uses: ["bowl", "spoon"],

      control: [
        { type: "start-when", from: "b" },
        { type: "finish-together", with: "a" },
      ],
      storage: [
        { condition: "freezer", max: "1 mo" },
        { condition: "fridge", max: "1 d" },
      ],
    },
  ],
  outputs: {
    out: {
      from: "m",
      conversions: [
        { qty: "1 [cup_us]", equals: "100 g" },
        { qty: "1 [tbs_us]", equals: "6 g" },
      ],
    },
  },
});

const parse = (value: unknown) => Implementation.parse(value);
const id = (value: unknown) => implementationId(FORMAT, parse(value));

const SET_KEYS = new Set([
  "tags",
  "authored",
  "spans",
  "after",
  "uses",
  "control",
  "storage",
  "conversions",
  "inputs",
  "peak",
  "kind",
]);

/** Reorders every set-like array of `full()` by the given ranks. */
function shuffle(value: unknown, ranks: readonly number[], key = ""): unknown {
  if (Array.isArray(value)) {
    const out = value.map((x) => shuffle(x, ranks));
    if (!SET_KEYS.has(key)) return out;
    return out
      .map((x, i) => ({ x, rank: ranks[i % ranks.length] ?? 0 }))
      .sort((a, b) => a.rank - b.rank)
      .map((e) => e.x);
  }
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shuffle(v, ranks, k)]));
  return value;
}

describe("set-like arrays", () => {
  it("are sorted by their elements' canonical JSON", () => {
    expect(canonicalForm(parse(shuffle(full(), [2, 1])))).toEqual(full());
  });

  it("never change the id when shuffled", () => {
    const expected = id(full());
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 2, maxLength: 5 }), (ranks) => {
        expect(id(shuffle(full(), ranks))).toBe(expected);
      }),
    );
  });

  it("reject a duplicate element instead of dropping it", () => {
    expect(() => canonicalForm(parse({ ...full(), tags: ["a", "a"] }))).toThrow(CanonicalError);
    expect(() => id({ ...full(), tags: ["a", "a"] })).toThrow(/duplicate/);
  });
});

describe("ordered arrays", () => {
  it("keep their authored order, so reordering one changes the id", () => {
    const base = full();
    const [x, y, ...rest] = base.nodes;
    expect(id({ ...base, nodes: [y, x, ...rest] })).not.toBe(id(base));
    const swapped = { ...base, nodes: base.nodes.map((n) => (n.id === "m" ? { ...n, in: ["y", "x"] } : n)) };
    expect(id(swapped)).not.toBe(id(base));
    expect(id({ ...base, notes: ["one", "two"] })).not.toBe(id({ ...base, notes: ["two", "one"] }));
    const ports = [
      { port: "out", product: localReferenceId("p", "p") },
      { port: "out2", product: localReferenceId("p", "q") },
    ];
    expect(id({ ...base, produces: ports })).not.toBe(id({ ...base, produces: [ports[1], ports[0]] }));
  });
});

describe("omit-if-default", () => {
  const impl = (node: object, more: object = {}) => ({
    id: "t",
    params: {},
    produces: [{ port: "out", product: localReferenceId("p", "p") }],
    nodes: [node],
    outputs: { out: { from: "a" } },
    ...more,
  });
  const op = { id: "a", kind: "op", technique: localReferenceId("t", "mix"), text: "a" };
  const input = { id: "a", kind: "input", product: localReferenceId("p", "flour") };

  it("drops false flags and linear scaling", () => {
    const written = impl({ ...input, utility: false, open: false, scaling: "linear" });
    expect(canonicalForm(parse(written))).toEqual(impl(input));
    expect(id(written)).toBe(id(impl(input)));
  });

  it("drops empty optional arrays, records, and provenance", () => {
    const written = impl(
      { ...op, in: [], after: [], uses: [], control: [], settings: {}, effects: {}, out: {}, provenance: {} },
      { tags: [], notes: [], raw_ingredients: [], applies: {}, equipment: {}, provenance: { spans: [] } },
    );
    expect(canonicalForm(parse(written))).toEqual(impl(op));
    expect(id(written)).toBe(id(impl(op)));
  });

  it("keeps required fields and the entries of a record", () => {
    const written = impl(op, { equipment: { bowl: {} } });
    expect(canonicalForm(parse(written))).toEqual(written);
    const empty = { ...impl(op), nodes: [], params: {}, outputs: {} };
    expect(canonicalForm(parse(empty))).toEqual(empty);
    const discard = impl({ id: "a", kind: "discard", in: [] });
    expect(canonicalForm(parse(discard))).toEqual(discard);
  });

  it("leaves the loose records and provenance's other keys as written", () => {
    const written = impl(op, {
      equipment: { bowl: { open: false, uses: ["b", "a"] } },
      provenance: { hadPrimarySource: [{ ref: "b" }, { ref: "a" }] },
    });
    expect(canonicalForm(parse(written))).toEqual(written);
  });

  it("writes an input with only `from` as the string, and attention with only `class` as the class", () => {
    const long = impl({
      ...op,
      in: [{ from: "x" }, { from: "y.port", as_needed: false }],
      time: { attention: { class: "active" } },
    });
    const short = impl({ ...op, in: ["x", "y.port"], time: { attention: "active" } });
    expect(canonicalForm(parse(long))).toEqual(short);
    expect(id(long)).toBe(id(short));
  });

  it("keeps an input as an object when it says more, or no string form can say it", () => {
    const written = impl({
      ...op,
      in: [{ from: "x", qty: "remainder" }, { from: "y", as_needed: true }, { from: "sub/z" }],
      time: { attention: { class: "intermittent", poll_every: "5 min" } },
    });
    expect(canonicalForm(parse(written))).toEqual(written);
  });

  it("keeps values that have no default", () => {
    const written = impl(
      { ...op, actor: "cook" },
      { params: { n: { kind: "scale", default: "1", measures: "input" } } },
    );
    expect(canonicalForm(parse(written))).toEqual(written);
  });

  it("never changes the input, and its result is a valid Implementation that is already canonical", () => {
    const written = parse(shuffle(full(), [2, 1]));
    const before = structuredClone(written);
    const once = canonicalForm(written);
    expect(written).toEqual(before);
    expect(canonicalForm(parse(once))).toEqual(once);
  });
});

describe("implementationId", () => {
  it("hashes the canonical form inside an envelope with the format", () => {
    const impl = parse(shuffle(full(), [2, 1]));
    expect(implementationId(FORMAT, impl)).toBe(
      contentId({ format: "recipe-graph/2", implementation: canonicalForm(impl) }),
    );
    expect(implementationId("recipe-graph/2.1", impl)).toBe(implementationId(FORMAT, impl));
    expect(implementationId("recipe-graph/1.0", impl)).not.toBe(implementationId(FORMAT, impl));
  });
});

describe("canonicalProduct", () => {
  it("sorts a Product's sets, drops its defaults, and keeps progressive values in order", () => {
    const canonical = {
      id: localReferenceId("p", "cream"),
      slug: "cream",
      name: "Cream",
      aliases: ["a", "b"],
      is_a: [localReferenceId("p", "liquid"), localReferenceId("p", "dairy")],
      allergens: ["milk", "soy"],
      purchase_units: ["[cup_us]", "[pt_us]"],
      conversions: [
        { qty: "1 [tbs_us]", equals: "15 g" },
        { qty: "1 [cup_us]", equals: "240 g" },
      ],
      storage: [
        { condition: "freezer", max: "1 mo" },
        { condition: "fridge", max: "1 d" },
      ],
      state: { peak: { values: ["soft", "firm"] } },
    };
    const written = {
      ...canonical,
      aliases: ["b", "a"],
      is_a: [...canonical.is_a].reverse(),
      allergens: ["soy", "milk"],
      purchase_units: ["[pt_us]", "[cup_us]"],
      conversions: [...canonical.conversions].reverse(),
      storage: [...canonical.storage].reverse(),
      state: { peak: { values: ["soft", "firm"], progressive: false } },
      provenance: {},
    };
    expect(canonicalProduct(Product.parse(written))).toEqual(canonical);
  });
});

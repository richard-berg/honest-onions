import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { RULES, lintImplementation } from "../src/lint/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const impl = (nodes: unknown[], outputs: Record<string, unknown> = { out: { from: "last" } }) =>
  Implementation.parse({ id: "t", produces: [{ port: "out", product: "p" }], params: {}, nodes, outputs });
const rules = (i: Implementation) => lintImplementation(i, lib).map((s) => `${s.rule} ${s.at}`);
const water = { id: "water", kind: "input", product: "water", qty: "2 [qt_us]" };
const op = (id: string, inputs: unknown[], extra: object = {}) => ({
  id,
  kind: "op",
  technique: "x",
  text: id,
  in: inputs,
  ...extra,
});

describe("lint rules on the fixtures", () => {
  const ids = new Set(RULES.map((r) => r.id));
  const expected = bundles.flatMap((b) =>
    ((b.expect?.["lint"] ?? []) as Array<{ rule: string; at: string }>)
      .filter((e) => ids.has(e.rule))
      .map((e) => `${e.rule} ${e.at}`),
  );
  const found = bundles.flatMap((b) => b.implementations.flatMap((i) => rules(i)));

  it("find nothing a fixture doesn't expect", () => {
    expect(found.filter((f) => !expected.includes(f))).toEqual([]);
  });

  it("find everything a fixture expects", () => {
    expect(expected.filter((e) => !found.includes(e))).toEqual([]);
  });
});

describe("double-use", () => {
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
    const flour = { id: "flour", kind: "input", product: "flour" };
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
    product: "onion-yellow",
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

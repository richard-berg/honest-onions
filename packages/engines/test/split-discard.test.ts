// Target: packages/engines/test/split-discard.test.ts
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";

// A discard that takes the rest may get nothing, like an Implementation output; it never waits for the rest.

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

const SPLIT = new Set(["split-overdraw", "partly-consumed"]);
const impl = (nodes: unknown[]) =>
  Implementation.parse({
    id: "t",
    produces: [{ port: "out", product: productId("p") }],
    params: {},
    nodes,
    outputs: { out: { from: "b" } },
  });
/** The split rules' findings only, as "<rule> <at>: <message>". */
const split = (i: Implementation) =>
  lintImplementation(i, lib)
    .filter((s) => SPLIT.has(s.rule))
    .map((s) => `${s.rule} ${s.at}: ${s.message}`);
/** Every finding's rule, in order. */
const rules = (i: Implementation) => lintImplementation(i, lib).map((s) => s.rule);
const op = (id: string, inputs: unknown[]) => ({ id, kind: "op", technique: techniqueId("x"), text: id, in: inputs });
const oil = { id: "oil", kind: "input", product: productId("oil-neutral"), qty: "10 [tbs_us]" };
const take = (qty: string) => ({ from: "oil", qty });
const discard = (...inputs: unknown[]) => ({ id: "d", kind: "discard", in: inputs });

describe("split-overdraw with a discard of the rest", () => {
  it("is quiet when measured draws take all of it and only the discard is left without (the issue's case)", () => {
    const i = impl([
      oil,
      op("a", [take("5 [tbs_us]")]),
      op("b", [take("5 [tbs_us]"), "a"]),
      discard(take("remainder")),
    ]);
    expect(split(i)).toEqual([]);
    expect(rules(i)).toEqual([]);
  });

  it("is quiet for a discard of the rest from a use, not only an input", () => {
    const i = impl([
      {
        id: "oil",
        kind: "use",
        product: productId("oil-neutral"),
        select: { buy: {} },
        qty: "10 [tbs_us]",
        measured: "before",
      },
      op("a", [take("5 [tbs_us]")]),
      op("b", [take("5 [tbs_us]"), "a"]),
      discard(take("remainder")),
    ]);
    expect(split(i)).toEqual([]);
  });

  it("is quiet for a discard that draws it whole, which double-use reports instead", () => {
    const i = impl([oil, op("a", [take("5 [tbs_us]")]), op("b", [take("5 [tbs_us]"), "a"]), discard("oil")]);
    expect(split(i)).toEqual([]);
    expect(rules(i)).toEqual(["double-use"]);
  });

  it("still fires when the measured draws take more than the stated amount", () => {
    const i = impl([
      oil,
      op("a", [take("6 [tbs_us]")]),
      op("b", [take("6 [tbs_us]"), "a"]),
      discard(take("remainder")),
    ]);
    expect(split(i)).toEqual(["split-overdraw t/oil: measured draws take 12 tbsp (a, b), more than its 10 tbsp"]);
  });

  it("still fires for a step that waits for the rest, beside a discard that measures its share", () => {
    const i = impl([
      oil,
      op("a", [take("5 [tbs_us]")]),
      discard(take("5 [tbs_us]")),
      op("b", ["a", take("remainder")]),
    ]);
    expect(split(i)).toEqual([
      "split-overdraw t/oil: measured draws take all of its 10 tbsp (a, d), leaving nothing for b",
    ]);
  });
});

describe("partly-consumed with a discard of the rest", () => {
  it("still counts the discard as taking the rest", () => {
    const i = impl([oil, op("a", [take("3 [tbs_us]")]), op("b", ["a"]), discard(take("remainder"))]);
    expect(split(i)).toEqual([]);
  });

  it("fires once the discard is gone", () => {
    const i = impl([oil, op("a", [take("3 [tbs_us]")]), op("b", ["a"])]);
    expect(split(i)).toEqual([
      'partly-consumed t/oil: measured draws take only 3 tbsp of its 10 tbsp (a), and nothing takes the rest: draw it with "remainder", discard it, or keep it as an output',
    ]);
  });
});

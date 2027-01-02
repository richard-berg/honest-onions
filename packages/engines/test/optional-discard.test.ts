import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { renderExpansion } from "../src/render/index.ts";

const juice = Implementation.parse({
  id: "juice",
  produces: [{ port: "out", product: productId("juice") }],
  params: { amount: { kind: "scale", default: "100 mL" } },
  nodes: [
    { id: "fruit", kind: "input", product: productId("orange"), qty: "200 g" },
    {
      id: "press",
      kind: "op",
      technique: techniqueId("press"),
      text: "Press the fruit.",
      in: ["fruit"],
      out: { juice: {}, seeds: {}, pulp: {} },
    },
    { id: "remove-seeds", kind: "discard", in: ["press.seeds"] },
    { id: "discard-pulp", kind: "discard", in: ["press.pulp"] },
    {
      id: "remove-pulp",
      kind: "choice",
      default: "omit",
      options: {
        omit: { inline: [], result: "press.juice" },
        include: { inline: ["discard-pulp"], result: "press.juice" },
      },
    },
  ],
  outputs: { out: { from: "remove-pulp" } },
});

const drink = Implementation.parse({
  id: "drink",
  produces: [{ port: "out", product: productId("drink") }],
  params: {},
  nodes: [
    {
      id: "base",
      kind: "use",
      product: productId("juice"),
      qty: "100 mL",
      measured: "after",
      select: { implementation: "juice" },
      choose: { "remove-pulp": "omit" },
    },
  ],
  outputs: { out: { from: "base" } },
});

const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [juice, drink] }]);

describe("optional discards", () => {
  it.each([
    { when: "by default", opts: {}, by: "default" },
    {
      when: "by explicit choice",
      opts: { choose: { "remove-pulp": "omit" } },
      by: "cook",
    },
  ])("omits the pulp discard $when", ({ opts, by }) => {
    const exp = expand(lib, "juice", opts);
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.map((n) => n.path)).toEqual(["fruit", "press", "remove-seeds"]);
    expect(exp.outputs).toEqual({ out: "press" });
    expect(exp.decisions).toEqual([
      { path: "remove-pulp", impl: "juice", options: ["omit", "include"], option: "omit", by },
    ]);
    expect(exp.dropped).toEqual([]);
    const text = renderExpansion(exp, lib);
    expect(text).toContain("discard press.seeds");
    expect(text).not.toContain("discard press.pulp");
  });

  it.each([
    { when: "by explicit choice", opts: { choose: { "remove-pulp": "include" } }, by: "cook" },
    { when: "by saved preference", opts: { prefs: { choices: { "juice/remove-pulp": "include" } } }, by: "preference" },
  ])("includes the pulp discard $when", ({ opts, by }) => {
    const exp = expand(lib, "juice", opts);
    expect(exp.issues).toEqual([]);
    expect(exp.decisions).toMatchObject([{ path: "remove-pulp", option: "include", by }]);
    expect(exp.dropped).toEqual([]);
    expect(exp.nodes.map((n) => n.path)).toEqual(["fruit", "press", "remove-seeds", "discard-pulp"]);
    expect(exp.outputs).toEqual({ out: "press" });
    const text = renderExpansion(exp, lib);
    expect(text).toContain("discard press.seeds");
    expect(text).toContain("discard press.pulp");
  });

  it("honors the parent's omission over the cook's conflicting pick", () => {
    expect(lib.issues).toEqual([]);
    const exp = expand(lib, "drink", { choose: { "base/remove-pulp": "include" } });
    expect(exp.issues).toEqual(["base/remove-pulp: the parent recipe fixed omit; the cook's include is ignored"]);
    expect(exp.decisions).toMatchObject([{ path: "base/remove-pulp", option: "omit", by: "parent" }]);
    expect(exp.nodes.some((n) => n.path === "base/discard-pulp")).toBe(false);
    expect(exp.nodes.map((n) => n.path)).toEqual(["base/fruit", "base/press", "base/remove-seeds"]);
    expect(exp.outputs).toEqual({ out: "base/press" });
    const text = renderExpansion(exp, lib);
    expect(text).toContain("discard base/press.seeds");
    expect(text).not.toContain("discard base/press.pulp");
  });
});

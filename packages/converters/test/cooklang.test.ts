import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bundle, type Implementation } from "@honestonions/recipe-schema";
import { fromCooklang, toCooklang } from "../src/index.ts";

const fixtures = new URL("../../../fixtures/recipes/", import.meta.url);
const bundles = readdirSync(fixtures)
  .filter((name) => name.endsWith(".json"))
  .map((name) => Bundle.parse(JSON.parse(readFileSync(new URL(name, fixtures), "utf8"))));
const products = bundles.flatMap((b) => b.products ?? []);
const implementations = bundles.flatMap((b) => b.implementations);

const find = (id: string): Implementation => {
  const impl = implementations.find((i) => i.id === id);
  if (!impl) throw new Error(`no fixture recipe ${id}`);
  return impl;
};

const source = { retrieved: "2026-12-21" };

const imported = (text: string) => {
  const bundle = Bundle.parse(fromCooklang(text, source));
  const [impl] = bundle.implementations;
  if (!impl) throw new Error("no implementation");
  return { bundle, impl };
};

describe("toCooklang", () => {
  it("writes a fixture recipe", async () => {
    await expect(toCooklang(find("pancakes-light-fluffy"), { products })).toMatchFileSnapshot(
      "golden/pancakes-light-fluffy.cook",
    );
  });

  it.each(implementations.map((i) => [i.id, i] as const))("round-trips %s to a valid bundle", (_id, impl) => {
    const text = toCooklang(impl, { products });
    expect(text).not.toMatch(/\{[a-z0-9_-]+\.[a-z0-9_-]+\}/);
    expect(() => imported(text)).not.toThrow();
  });

  it("escapes characters Cooklang would read as markup", () => {
    const text = toCooklang({
      id: "x",
      produces: [{ port: "out", product: "x" }],
      params: {},
      nodes: [{ id: "a", kind: "op", technique: "step", text: "Set #3 @ ~5 -- done" }],
      outputs: { out: { from: "a" } },
    });
    expect(text).toContain("Set no. 3 at about 5 — done");
  });
});

describe("fromCooklang", () => {
  const text = `---
title: "Toast"
servings: 2
---

> Better with good bread. -- a comment

-- a comment on its own line

Toast @bread{2%slices} in a #toaster{} for ~{3-4%minutes}. [- hidden -]

Spread @?salted butter{1 1/2%tbsp}(softened) on @&(~1)toast{} and @&bread{}.

== Serve ==

Serve @./sauces/jam{} to taste, @salt{a pinch}.
`;
  const { bundle, impl } = imported(text);
  const node = (id: string) => impl.nodes.find((n) => n.id === id);

  it("reads the metadata, notes, and sections", () => {
    expect(impl.name).toBe("Toast");
    expect(impl.maturity).toBe("L1");
    expect(impl.produces[0]?.qty).toBe("2 {serving}");
    expect(impl.notes).toEqual(["Better with good bread.", "Section: Serve"]);
    expect(impl.equipment).toEqual({ toaster: { type: "toaster" } });
  });

  it("reads ingredients with amounts, optional marks, and preparations", () => {
    expect(node("bread")).toMatchObject({ kind: "input", product: "bread", qty: "2 {slice}" });
    expect(node("salted-butter")).toMatchObject({ qty: "3/2 [tbs_us]", optional: true, prep: "softened" });
    expect(node("jam")).toMatchObject({ note: "recipe reference: ./sauces/jam" });
    expect(node("salt")).toMatchObject({ note: "amount: a pinch" });
    expect(bundle.products?.map((p) => p.id)).toEqual(["toast", "bread", "salted-butter", "jam", "salt"]);
  });

  it("turns step references into edges and keeps the step order", () => {
    expect(node("step-1")).toMatchObject({
      text: "Toast {bread} in a toaster for 3-4 minutes.",
      in: ["bread"],
      uses: ["toaster"],
      time: { attention: "active", duration: "3-4 min" },
    });
    expect(node("step-2")).toMatchObject({
      text: "Spread {salted-butter} on {step-1} and {bread}.",
      in: ["salted-butter", "step-1", "bread"],
    });
    expect(node("step-3")).toMatchObject({ in: ["jam", "salt"], after: ["step-2"] });
  });

  it("takes a step's food once; a second reference only waits", () => {
    const { impl: twice } = imported("Make it.\n\nUse @&(~1)it{}.\n\nUse @&(~2)it{} again.\n");
    expect(twice.nodes.find((n) => n.id === "step-3")).toMatchObject({ after: ["step-1", "step-2"] });
  });

  it("refuses a file with no steps", () => {
    expect(() => fromCooklang("---\ntitle: x\n---\n", source)).toThrow("no steps");
  });
});

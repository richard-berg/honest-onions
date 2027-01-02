import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentTypes, privateProductId, type Implementation } from "@honestonions/recipe-schema";
import { fromCooklang, toCooklang } from "../src/index.ts";

const fixtures = new URL("../../../fixtures/recipes/", import.meta.url);
const bundles = readdirSync(fixtures)
  .filter((name) => name.endsWith(".json"))
  .map((name) => Bundle.parse(JSON.parse(readFileSync(new URL(name, fixtures), "utf8"))));
const equipmentTypes = EquipmentTypes.parse(
  JSON.parse(readFileSync(new URL("../../../packages/reference-data/equipment-types.json", import.meta.url), "utf8")),
).equipment_types;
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
    await expect(toCooklang(find("pancakes-light-fluffy"), { products, equipmentTypes })).toMatchFileSnapshot(
      "golden/pancakes-light-fluffy.cook",
    );
  });

  it.each(implementations.map((i) => [i.id, i] as const))("round-trips %s to a valid bundle", (_id, impl) => {
    const text = toCooklang(impl, { products, equipmentTypes });
    expect(text).not.toMatch(/\{[a-z0-9_-]+\.[a-z0-9_-]+\}/);
    expect(() => imported(text)).not.toThrow();
  });

  it("preserves a batch requirement in words without making it a purchase total", () => {
    const text = toCooklang(find("guava-soda-alinea"), { products, equipmentTypes });
    expect(text).toContain("@CO2 cartridge{1 per siphon batch}");
    const { impl } = imported(text);
    const cartridge = impl.nodes.find((node) => node.kind === "input" && node.note === "amount: 1 per siphon batch");
    expect(cartridge).toBeDefined();
    expect(cartridge).not.toHaveProperty("qty");
  });

  it("escapes characters Cooklang would read as markup", () => {
    const text = toCooklang({
      id: "x",
      produces: [{ port: "out", product: privateProductId("x") }],
      params: {},
      nodes: [{ id: "a", kind: "op", technique: "t-fqp67cexthu", text: "Set #3 @ ~5 -- done" }],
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
    expect(impl.equipment).toEqual({ toaster: { type: "e-nztry2re9tv" } });
  });

  it("reads ingredients with amounts, optional marks, and preparations", () => {
    expect(node("bread")).toMatchObject({ kind: "input", product: privateProductId("bread"), qty: "2 {slice}" });
    expect(node("salted-butter")).toMatchObject({
      kind: "choice",
      default: "omit",
      options: { include: { qty: "3/2 [tbs_us]" }, omit: { inline: [], result: { absent: true } } },
      prep: "softened",
    });
    expect(node("jam")).toMatchObject({ note: "recipe reference: ./sauces/jam" });
    expect(node("salt")).toMatchObject({ note: "amount: a pinch" });
    expect(bundle.products?.map((p) => p.slug)).toEqual(["toast", "bread", "salted-butter", "jam", "salt"]);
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
      in: [{ from: "salted-butter", accepts_absence: true }, "step-1", "bread"],
    });
    expect(node("step-3")).toMatchObject({ in: ["jam", "salt"], after: ["step-2"] });
  });

  it("takes a step's food once; a second reference only waits", () => {
    const { impl: twice } = imported("Make it.\n\nUse @&(~1)it{}.\n\nUse @&(~2)it{} again.\n");
    expect(twice.nodes.find((n) => n.id === "step-3")).toMatchObject({ after: ["step-1", "step-2"] });
  });

  it("treats a named unit matching an inherited property as ordinary text", () => {
    const { impl } = imported("Stir in @salt{1%constructor}.");
    expect(impl.nodes.find((node) => node.kind === "input")).toMatchObject({ qty: "1 {constructor}" });
  });

  it("refuses a file with no steps", () => {
    expect(() => fromCooklang("---\ntitle: x\n---\n", source)).toThrow("no steps");
  });
});

it("resolves Cooklang cookware aliases across renames", () => {
  const read = (options = {}) =>
    fromCooklang("Mix in a #mixing bowl{}.", { retrieved: "2026-12-19", ...options }).implementations[0]?.equipment?.[
      "mixing-bowl"
    ]?.type;
  expect(read()).toBe("e-xag44r7ghjv");
  expect(read({ equipmentTypes: [{ id: "e-6u5qxngz92b", slug: "basin", aliases: ["mixing-bowl"] }] })).toBe(
    "e-6u5qxngz92b",
  );
});

it("rejects legacy IDs from a custom cookware catalog", () => {
  expect(() =>
    fromCooklang("Mix in a #bowl{}.", {
      retrieved: "2026-12-19",
      equipmentTypes: [{ id: "bowl", slug: "bowl" }],
    }),
  ).toThrow(/reference ID/);
});

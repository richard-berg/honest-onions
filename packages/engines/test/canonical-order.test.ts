// Target: packages/engines/test/canonical-order.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  DRAFT_FORMAT,
  Implementation,
  canonicalForm,
  implementationId,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";
import { renderExpansion, renderImplementation, renderReview, renderShopping } from "../src/render/index.ts";
import { shoppingList } from "../src/scale/index.ts";
import { schedule } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

/** Everything a cook or a tool reads from each recipe. */
function outputs(from: readonly Bundle[]): Record<string, unknown> {
  const l = buildLibrary(from);
  return Object.fromEntries(
    [...l.implementations.values()].map((impl) => {
      const exp = expand(l, impl.id);
      return [
        impl.id,
        {
          card: renderImplementation(impl, l),
          lint: lintImplementation(impl, l),
          expansion: renderExpansion(exp, l),
          review: renderReview(exp, l),
          shopping: renderShopping(shoppingList(exp, l), l),
          timeline: schedule(exp, l),
        },
      ];
    }),
  );
}

const SET_KEYS = new Set(["tags", "authored", "spans", "after", "uses", "control", "storage", "conversions"]);
const PRODUCT_SET_KEYS = new Set(["aliases", "is_a", "allergens", "purchase_units"]);

/** Reverses every set-like array. */
function reversed(value: unknown, key = "", parent = "", inOption = false): unknown {
  // A loose record inside provenance: its arrays, `spans` included, stay as written.
  if (key === "hadPrimarySource") return value;
  if (Array.isArray(value)) {
    const out = value.map((x) => reversed(x, "", key, inOption));
    const isSet =
      SET_KEYS.has(key) ||
      PRODUCT_SET_KEYS.has(key) ||
      (key === "inputs" && inOption) ||
      parent === "state" ||
      parent === "when";
    return isSet ? out.reverse() : out;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, reversed(v, k, key, inOption || k === "options")]),
    );
  return value;
}

describe("canonical form and the engines", () => {
  it("read the same recipe from the canonical form as from the authored one", { timeout: 60_000 }, () => {
    const canonical = bundles.map((b) => ({ ...b, implementations: b.implementations.map(canonicalForm) }));
    expect(outputs(canonical.map((b) => Bundle.parse(b)))).toEqual(outputs(bundles));
  });

  it("never depend on a set's authored order", { timeout: 60_000 }, () => {
    const shuffled = bundles.map((b) =>
      Bundle.parse({ ...b, products: reversed(b.products ?? []), implementations: reversed(b.implementations) }),
    );
    expect(outputs(shuffled)).toEqual(outputs(bundles));
  });

  it("print a card's tags, control edges, and storage limits in one order", () => {
    const op = (id: string, extra: object = {}) => ({ id, kind: "op", technique: "mix", text: id, ...extra });
    const card = (tags: string[], control: object[], storage: object[]) => {
      const impl = Implementation.parse({
        id: "t",
        tags,
        params: {},
        produces: [{ port: "out", product: "p" }],
        nodes: [op("a"), op("b"), op("c", { after: ["a", "b"], control, storage })],
        outputs: { out: { from: "c", storage } },
      });
      return renderImplementation(impl, lib);
    };
    const tags = ["x", "y"];
    const control = [
      { type: "finish-together", with: "a" },
      { type: "start-when", from: "b" },
    ];
    const storage = [
      { condition: "freezer", max: "1 mo" },
      { condition: "fridge", max: "1 d" },
    ];
    expect(card([...tags].reverse(), [...control].reverse(), [...storage].reverse())).toBe(
      card(tags, control, storage),
    );
  });
});

describe("content ids of library recipes", () => {
  it("are remembered per format, and printed on the card", () => {
    const impl = lib.implementations.get("chocolate-pots-de-creme")!;
    expect(lib.formats.get(impl.id)).toBe(DRAFT_FORMAT);
    expect(renderImplementation(impl, lib).split("\n")[1]).toBe(`   ${implementationId(DRAFT_FORMAT, impl)}`);
  });
});

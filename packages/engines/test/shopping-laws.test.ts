// Target: packages/engines/test/shopping-laws.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Rational,
  Bundle,
  ZERO,
  add,
  cmp,
  convertQuantity,
  div,
  displayQuantity,
  formatQuantity,
  isNamedUnit,
  mul,
  parseQuantity,
  parseStrictJson,
  pluralizeNamed,
  rat,
  scaleQuantity,
  sub,
  unitDef,
} from "@honestonions/recipe-schema";
import { type Expansion, buildLibrary, conversionsOf, expand } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

/** A fixed seed: the same cases run on every machine and every run. */
const RUNS = { seed: 133, numRuns: 300 } as const;

const purchaseUnits = (product: string) => lib.products.get(product)?.purchase_units ?? [];

/** The recipe's first scale param, in key order: what the cook sets ("6 {guest}", "81 g"). */
function scaleParam(implId: string): [string, string] | undefined {
  const params = lib.implementations.get(implId)?.params ?? {};
  const key = Object.keys(params)
    .sort()
    .find((k) => params[k]?.kind === "scale");
  const p = key === undefined ? undefined : params[key];
  return key !== undefined && p?.kind === "scale" ? [key, p.default] : undefined;
}

/** Every recipe with a scale param whose shopping list has a Product that lists purchase units, by id. */
const ROOTS = [...lib.implementations.keys()]
  .sort()
  .filter(
    (id) =>
      scaleParam(id) !== undefined &&
      shoppingList(expand(lib, id), lib).lines.some((l) => purchaseUnits(l.product).length > 0),
  );

/** The cook's servings: the recipe's default scaled by k/4, from a quarter to 24 times. */
const servings = fc
  .record({ root: fc.constantFrom(...ROOTS), k: fc.integer({ min: 1, max: 96 }) })
  .map(({ root, k }) => {
    const [key, dflt] = scaleParam(root)!;
    return { root, params: { [key]: formatQuantity(scaleQuantity(parseQuantity(dflt), rat(k, 4))) } };
  });

/** The amounts the list totals for a Product: bought inputs, bought uses, and chosen options. */
function leaves(exp: Expansion, product: string) {
  return exp.nodes.flatMap((x) => {
    const node = x.node;
    if (node.kind === "input")
      return !node.utility && !x.boundFrom && (x.product ?? node.product) === product && x.qty ? [x.qty] : [];
    if (node.kind === "use") return (x.bought || x.unresolved) && node.product === product && x.qty ? [x.qty] : [];
    if (node.kind !== "choice" || !x.option) return [];
    const opt = node.options[x.option];
    if (!opt || "select" in opt || "inline" in opt) return [];
    if (opt.inputs)
      return opt.inputs
        .filter((i) => !i.utility && i.product === product)
        .map((i) => scaleQuantity(parseQuantity(i.qty), x.factor));
    return opt.product === product && x.qty ? [x.qty] : [];
  });
}

/** The exact need in `unit`, summing the top of every range; undefined if some amount doesn't convert. */
function need(exp: Expansion, product: string, unit: string): Rational | undefined {
  const like = parseQuantity(`1 ${unit}`);
  let total = ZERO;
  for (const q of leaves(exp, product)) {
    for (const term of q.terms) {
      const t = convertQuantity({ terms: [term] }, like, conversionsOf(lib, product))?.terms[0];
      if (!t) return undefined;
      total = add(total, t.hi ?? t.lo);
    }
  }
  return total;
}

const names = (unit: string) => {
  const def = isNamedUnit(unit) ? undefined : unitDef(unit);
  const inner = unit.slice(1, -1);
  return def ? [def.singular, def.plural] : [inner, pluralizeNamed(inner)];
};

/** Reads "6 sticks (need about 5½)" as the whole number bought and the unit it's in. */
function bought(total: string, candidates: readonly string[]): { count: Rational; unit: string } {
  const m = /^(\d+) (.+?)(?: \(need .+\))?$/.exec(total);
  expect(m, `a whole-number total: ${total}`).not.toBeNull();
  // A bag label also states the fixture's package size. Check that before using the unit.
  const label = m![2]!;
  const unit = candidates.find((u) => names(u).includes(label) || (u === "{bag}" && /^× [45] lb bag$/.test(label)));
  expect(unit, `a known unit in ${total}`).toBeDefined();
  return { count: rat(BigInt(m![1]!)), unit: unit! };
}

function linesWithPurchaseUnits(root: string, params: Record<string, string>) {
  const exp = expand(lib, root, { params });
  return shoppingList(exp, lib)
    .lines.filter((l) => purchaseUnits(l.product).length > 0)
    .map((line) => {
      const amounts = leaves(exp, line.product);
      // The oracle must see every amount the list added up.
      expect(amounts).toHaveLength(line.parts.length);
      expect(line.totals).toHaveLength(1);
      const units = [...purchaseUnits(line.product), ...amounts.flatMap((q) => q.terms.flatMap((t) => t.unit ?? []))];
      const buy = bought(line.totals[0]!, units);
      if (buy.unit === "{bag}") {
        const size = conversionsOf(lib, line.product).find((f) => f.qty === "1 {bag}")?.equals;
        expect(size).toBeDefined();
        expect(line.totals[0]).toContain(" × " + displayQuantity(parseQuantity(size!)) + " bag (need ");
      }
      return { exp, line, buy };
    });
}

describe("shopping totals at generated servings", () => {
  it("cover the recipes that buy by the stick and by the pound", () => {
    expect(ROOTS).toEqual(expect.arrayContaining(["menu-fall-dinner", "jelly-of-quail-fat-duck", "pie-dough-easy"]));
  });

  it("never buy less than the exact need", () => {
    fc.assert(
      fc.property(servings, ({ root, params }) => {
        for (const { exp, line, buy } of linesWithPurchaseUnits(root, params)) {
          const exact = need(exp, line.product, buy.unit);
          expect(exact, `${root} ${line.product} in ${buy.unit}`).toBeDefined();
          expect(cmp(buy.count, exact!), `${root} ${JSON.stringify(params)}: ${line.totals[0]}`).toBeGreaterThanOrEqual(
            0,
          );
        }
      }),
      RUNS,
    );
  });

  it("buy in a purchase unit that wastes at most one of the smallest, whenever every amount converts", () => {
    fc.assert(
      fc.property(servings, ({ root, params }) => {
        for (const { exp, line, buy } of linesWithPurchaseUnits(root, params)) {
          const per = purchaseUnits(line.product).flatMap((u) => {
            const n = need(exp, line.product, u);
            return n ? [{ unit: u, need: n }] : [];
          });
          if (per.length < purchaseUnits(line.product).length) continue;
          expect(purchaseUnits(line.product)).toContain(buy.unit);
          // The smallest unit is the one the need takes the most of.
          const smallest = per.reduce((a, b) => (cmp(b.need, a.need) > 0 ? b : a));
          const picked = per.find((p) => p.unit === buy.unit)!;
          const waste = mul(sub(buy.count, picked.need), div(smallest.need, picked.need));
          expect(cmp(waste, rat(1)), `${root} ${JSON.stringify(params)}: ${line.totals[0]}`).toBeLessThanOrEqual(0);
        }
      }),
      RUNS,
    );
  });
});

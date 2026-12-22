import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, ConformanceCase, displayQuantity, parseStrictJson } from "@honestonions/recipe-schema";
import { allergens, buildLibrary, dependents, diff, expand, interfaceDiff, merge } from "../src/core/index.ts";
import { shoppingList } from "../src/scale/index.ts";
import { readHistory, resolved, versionNamed } from "./history.ts";

const root = join(import.meta.dirname, "../../..");
const lib = buildLibrary(
  readdirSync(join(root, "fixtures/recipes"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(root, "fixtures/recipes", f), "utf8")))),
);

const dir = join(root, "conformance/engines");
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort();

describe("engine conformance cases (conformance/engines)", () => {
  it("has cases", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(file, () => {
      const c = ConformanceCase.parse(parseStrictJson(readFileSync(join(dir, file), "utf8")));
      if (c.op === "dependents") {
        const direct = dependents(lib, c.product).filter((d) => d.via.length === 1);
        expect(Object.fromEntries(direct.map((d) => [d.impl, d.pin]).sort())).toEqual(c.expect);
        return;
      }
      if (c.op === "history") {
        const history = readHistory(c.history);
        const [base, ours, theirs] = [c.base, c.ours, c.theirs].map((name) => versionNamed(history, name));
        if (!base || !ours || !theirs) throw new Error("a history case names three Versions");
        const iface = interfaceDiff(resolved(history, base), resolved(history, theirs));
        expect(iface.compatibility).toBe(c.expect.compatibility);
        expect(iface.reasons.map(({ part, at }) => ({ part, at }))).toEqual(c.expect.reasons);
        expect(diff(base, theirs).changes).toEqual(c.expect.changes);
        const merged = merge(base, ours, theirs);
        expect(merged.conflicts).toEqual(c.expect.conflicts);
        if (c.expect.merged !== undefined) {
          const want = versionNamed(history, c.expect.merged);
          expect(diff(want, merged.draft).changes).toEqual([]);
          expect(diff(want, merged.draft).order).toEqual([]);
        }
        return;
      }
      const { params, select, choose, includeOptional } = c.options ?? {};
      const library = c.bundles ? buildLibrary(c.bundles) : lib;
      const exp = expand(library, c.implementation, {
        ...(params && { params }),
        ...(select && { select }),
        ...(choose && { choose }),
        ...(includeOptional !== undefined && { includeOptional }),
      });
      const want = c.expect;
      if (want.issues) expect(exp.issues.map(String)).toEqual(want.issues);
      if (want.selections) {
        expect(
          exp.selections.map((s) => ({
            at: s.at,
            product: s.product,
            impl: s.impl,
            demand: displayQuantity(s.demand),
            ...(want.selections?.find((w) => w.at === s.at)?.option === undefined ? {} : { option: s.option }),
            ...(want.selections?.find((w) => w.at === s.at)?.override === undefined ? {} : { override: s.override }),
          })),
        ).toEqual(want.selections);
      }
      if (want.decisions) {
        expect(
          Object.fromEntries(
            Object.keys(want.decisions).map((path) => {
              const d = exp.decisions.find((x) => x.path === path);
              return [path, d && { option: d.option, by: d.by }];
            }),
          ),
        ).toEqual(want.decisions);
      }
      if (want.outputs) expect(exp.outputs).toEqual(want.outputs);
      if (want.batches) {
        expect(
          exp.batches.map((b) => ({
            path: b.path,
            members: b.members.map((m) => ({ at: m.path, demand: displayQuantity(m.demand) })),
          })),
        ).toEqual(want.batches);
      }
      const shop = shoppingList(exp);
      for (const [path, qty] of Object.entries(want.quantities ?? {})) {
        const n = exp.nodes.find((x) => x.path === path);
        expect(n?.qty ? displayQuantity(n.qty) : undefined, path).toBe(qty);
      }
      for (const [product, totals] of Object.entries(want.shopping ?? {})) {
        expect(shop.lines.find((l) => l.product === product)?.totals.join(" + ") ?? null, product).toBe(totals);
      }
      if (want.optional) expect(shop.optional.map((o) => o.product)).toEqual(want.optional);
      if (want.allergens) expect(Object.fromEntries(allergens(exp, library))).toEqual(want.allergens);
    });
  }
});

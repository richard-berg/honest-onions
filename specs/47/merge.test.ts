// Target: packages/engines/test/merge.test.ts
// Three-way merge (domain model › Versioning › Three-way merge, #47).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Bundle, Implementation, canonicalForm, canonicalJson, parseStrictJson } from "@honestonions/recipe-schema";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Recipe, buildLibrary, graphIssues, merge, wrapLibrary } from "../src/core/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);
const locks = wrapLibrary(lib).versions;
const fixtures: Recipe[] = [...lib.implementations.values()].map((implementation) => ({
  implementation,
  lock: locks.get(implementation.id)?.version.lock ?? {},
}));

/** The parts of a small bread recipe that the tests edit. */
interface Parts {
  flour: string;
  water: string;
  text: string;
  technique: string;
  max: string;
  extra: Record<string, unknown>[];
  into: string[];
}
const BASE: Parts = {
  flour: "500 g",
  water: "350 g",
  text: "Combine.\nKnead.\nRest.",
  technique: "mix",
  max: "2 d",
  extra: [],
  into: ["flour", "water"],
};
type Edit = (p: Parts) => Parts;

const bread = (p: Parts): Recipe => ({
  implementation: Implementation.parse({
    id: "bread",
    params: { servings: { kind: "scale", default: "4 {serving}" } },
    produces: [{ port: "loaf", product: "bread" }],
    nodes: [
      { id: "flour", kind: "input", product: "flour", qty: p.flour },
      { id: "water", kind: "input", product: "water", qty: p.water },
      ...p.extra,
      { id: "mix", kind: "op", technique: p.technique, in: p.into, text: p.text },
    ],
    outputs: { loaf: { from: "mix", storage: [{ condition: "fridge", max: p.max }] } },
  }),
  lock: {},
});
const make = (...edits: Edit[]): Recipe => bread(edits.reduce((p, e) => e(p), BASE));
const set =
  (patch: Partial<Parts>): Edit =>
  (p) => ({ ...p, ...patch });
const ingredient = (id: string, qty = "10 g") => ({ id, kind: "input", product: id, qty });
const add =
  (id: string, qty?: string): Edit =>
  (p) => ({ ...p, extra: [...p.extra, ingredient(id, qty)], into: [...p.into, id] });

const base = make();
/** The recipe and Lock, without the Implementation's id. */
const content = (r: Recipe) =>
  canonicalJson({ implementation: canonicalForm({ ...r.implementation, id: "x" }), lock: r.lock });
const classes = (r: ReturnType<typeof merge>) => r.conflicts.map((c) => c.class);

describe("merge: clean cases", () => {
  it("takes the side that changed, field by field", () => {
    const ours = make(set({ flour: "550 g" }));
    const theirs = make(set({ water: "360 g" }));
    const r = merge(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(content(r.draft)).toBe(content(make(set({ flour: "550 g" }), set({ water: "360 g" }))));
  });

  it("agrees when both sides made the same change or addition", () => {
    const side = make(set({ flour: "550 g" }), add("salt"));
    const r = merge(base, side, side);
    expect(r.conflicts).toEqual([]);
    expect(content(r.draft)).toBe(content(side));
  });

  it("removes what one side removed and the other left alone", () => {
    const stored = make(set({ max: "3 d" }));
    const without = make((p) => ({ ...p, into: ["flour"] }));
    const r = merge(base, without, stored);
    expect(r.conflicts).toEqual([]);
    expect(content(r.draft)).toBe(content(make(set({ max: "3 d", into: ["flour"] }))));
  });

  it("puts both sides' additions in one place, the block whose first key sorts first going first", () => {
    for (const [ours, theirs] of [
      [make(add("yeast")), make(add("salt"))],
      [make(add("salt")), make(add("yeast"))],
    ] as const) {
      const r = merge(base, ours, theirs);
      expect(r.conflicts).toEqual([]);
      expect(content(r.draft)).toBe(content(make(add("salt"), add("yeast"))));
    }
  });

  it("merges text line by line when the edits don't overlap", () => {
    const ours = make(set({ text: "Combine well.\nKnead.\nRest." }));
    const theirs = make(set({ text: "Combine.\nKnead.\nRest overnight." }));
    const r = merge(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(content(r.draft)).toBe(content(make(set({ text: "Combine well.\nKnead.\nRest overnight." }))));
  });
});

describe("merge: conflicts", () => {
  it("edit-edit: both changed a field differently, and the draft holds the base value", () => {
    const r = merge(base, make(set({ flour: "550 g" })), make(set({ flour: "600 g" })));
    expect(r.conflicts).toMatchObject([
      { class: "edit-edit", entity: { node: "flour" }, field: "qty", base: "500 g", ours: "550 g", theirs: "600 g" },
    ]);
    expect(content(r.draft)).toBe(content(base));
  });

  it("edit-edit: overlapping text edits", () => {
    const r = merge(base, make(set({ text: "Stir.\nKnead.\nRest." })), make(set({ text: "Whisk.\nKnead.\nRest." })));
    expect(r.conflicts).toMatchObject([{ class: "edit-edit", field: "text" }]);
    expect(content(r.draft)).toBe(content(base));
  });

  it("edit-delete: one side removed an entity that the other changed", () => {
    const changed = make(add("salt", "12 g"));
    const withSalt = make(add("salt"));
    const r = merge(withSalt, base, changed);
    expect(classes(r)).toEqual(["edit-delete"]);
    expect(r.conflicts[0]?.entity).toMatchObject({ node: "salt" });
    expect(content(r.draft)).toBe(content(withSalt));
  });

  it("add-add: both added one key with different content, and the draft has nothing there", () => {
    const r = merge(base, make(add("salt", "10 g")), make(add("salt", "12 g")));
    expect(classes(r)).toContain("add-add");
    expect(r.draft.implementation.nodes.filter((n) => n.id === "salt" && "qty" in n && n.qty)).toEqual([]);
  });

  it("order: both reordered the base's keys differently, and the draft keeps the base order", () => {
    const three = (into: string[]) => make(set({ extra: [ingredient("salt")], into }));
    const r = merge(
      three(["flour", "water", "salt"]),
      three(["salt", "flour", "water"]),
      three(["water", "flour", "salt"]),
    );
    expect(classes(r)).toEqual(["order"]);
    expect(content(r.draft)).toBe(content(three(["flour", "water", "salt"])));
  });

  it("dangling-ref: one side removed a node that the other started drawing", () => {
    const brine = { id: "brine", kind: "op", technique: "mix", in: ["salt"], text: "Dissolve." };
    const two = make(set({ extra: [ingredient("salt")] }));
    const drawn = make(set({ extra: [ingredient("salt"), brine] }));
    const r = merge(two, base, drawn);
    expect(classes(r)).toContain("dangling-ref");
  });

  it("invalid: every field merged, but the recipe has a cycle", () => {
    const op = (id: string, after?: string) => ({
      id,
      kind: "op",
      technique: "mix",
      text: id,
      ...(after ? { after: [after] } : {}),
    });
    const recipe = (a?: string, b?: string) => make(set({ extra: [op("a", a), op("b", b)] }));
    const r = merge(recipe(), recipe("b"), recipe(undefined, "a"));
    expect(classes(r)).toContain("invalid");
  });

  it("invalid: the caller's own recipe checks count too", () => {
    const r = merge(base, make(set({ flour: "550 g" })), base, {
      check: (draft) => (draft.nodes.length > 1 ? ["too many nodes"] : []),
    });
    expect(r.conflicts).toMatchObject([{ class: "invalid", message: "too many nodes" }]);
  });

  it("refactor: one side's lineage moves a node the other changed", () => {
    const split = make((p) => ({ ...p, extra: [ingredient("liquid")], into: ["flour", "water", "liquid"] }));
    const changed = make(set({ water: "360 g" }));
    expect(merge(base, split, changed).conflicts).toEqual([]);
    const r = merge(base, split, changed, {
      lineage: { ours: [{ kind: "split", from: ["water"], to: ["water", "liquid"] }] },
    });
    expect(classes(r)).toContain("refactor");
  });
});

describe("merge: the Lock", () => {
  const tart = Implementation.parse({
    id: "tart",
    params: {},
    produces: [{ port: "out", product: "tart" }],
    nodes: [
      { id: "shell", kind: "use", product: "shell", qty: "1", measured: "after", select: { implementation: "shell" } },
    ],
    outputs: { out: { from: "shell" } },
  });
  const hash = (digit: string) => `sha-256:${digit.repeat(64)}`;
  const at = (digit: string): Recipe => ({ implementation: tart, lock: { shell: hash(digit) } });

  it("conflicts when both moved a pin's Lock and neither descends from the other", () => {
    const r = merge(at("a"), at("b"), at("c"));
    expect(classes(r)).toEqual(["lock"]);
    expect(r.draft.lock).toEqual({ shell: hash("a") });
  });

  it("takes the descendant when the caller says one descends from the other", () => {
    const descends = (newer: string, older: string) => newer === hash("c") && older === hash("b");
    for (const [ours, theirs] of [
      [at("b"), at("c")],
      [at("c"), at("b")],
    ] as const) {
      const r = merge(at("a"), ours, theirs, { descends });
      expect(r.conflicts).toEqual([]);
      expect(r.draft.lock).toEqual({ shell: hash("c") });
    }
  });
});

/** Edits that each change a different field, none removing anything. */
const DIFFERENT_FIELDS: Edit[] = [
  set({ flour: "550 g" }),
  set({ water: "360 g" }),
  set({ text: "Combine.\nKnead.\nRest long." }),
  set({ technique: "knead" }),
  set({ max: "3 d" }),
];
/** Edits that may collide with each other. */
const ANY_EDIT: Edit[] = [
  ...DIFFERENT_FIELDS,
  set({ flour: "600 g" }),
  set({ text: "Stir.\nKnead.\nRest." }),
  add("salt"),
  add("salt", "12 g"),
  add("yeast"),
  set({ into: ["water", "flour"] }),
];
const anyEdits = fc.subarray(ANY_EDIT, { maxLength: 4 });
/** Two `add`s of one id would not parse. */
const parses = (edits: Edit[]) => {
  const extra = edits.reduce((p, e) => e(p), BASE).extra;
  return new Set(extra.map((n) => n["id"])).size === extra.length;
};
const side = anyEdits.filter(parses).map((edits) => make(...edits));

describe("merge: properties", () => {
  it("of a side with the base, or with itself, is that side", () => {
    for (const r of fixtures) {
      const merged = merge(r, r, r);
      expect(merged.conflicts).toEqual([]);
      expect(content(merged.draft)).toBe(content(r));
    }
    fc.assert(
      fc.property(side, side, (b, a) => {
        for (const merged of [merge(b, a, b), merge(b, b, a), merge(b, a, a)]) {
          expect(merged.conflicts).toEqual([]);
          expect(content(merged.draft)).toBe(content(a));
        }
      }),
    );
  });

  it("swaps only the conflicts' sides when ours and theirs swap", () => {
    fc.assert(
      fc.property(side, side, (x, y) => {
        const one = merge(base, x, y);
        const two = merge(base, y, x);
        expect(content(two.draft)).toBe(content(one.draft));
        expect(canonicalJson(two.conflicts)).toBe(
          canonicalJson(
            one.conflicts.map(({ ours, theirs, ...rest }) => ({
              ...rest,
              ...(theirs === undefined ? {} : { ours: theirs }),
              ...(ours === undefined ? {} : { theirs: ours }),
            })),
          ),
        );
      }),
    );
  });

  it("has no conflict when the sides change different fields, and holds both changes", () => {
    fc.assert(
      fc.property(fc.subarray(DIFFERENT_FIELDS), fc.subarray(DIFFERENT_FIELDS), (a, b) => {
        const theirs = b.filter((e) => !a.includes(e));
        const r = merge(base, make(...a), make(...theirs));
        expect(r.conflicts).toEqual([]);
        expect(content(r.draft)).toBe(content(make(...a, ...theirs)));
      }),
    );
  });

  it("with no conflict passes the recipe checks and holds no node id neither side had", () => {
    let checked = 0;
    fc.assert(
      fc.property(side, side, (x, y) => {
        const r = merge(base, x, y);
        if (r.conflicts.length) return;
        checked++;
        expect(graphIssues(r.draft.implementation)).toEqual([]);
        const known = new Set([...x.implementation.nodes, ...y.implementation.nodes].map((n) => n.id));
        expect(r.draft.implementation.nodes.filter((n) => !known.has(n.id))).toEqual([]);
      }),
    );
    expect(checked).toBeGreaterThan(0);
  });

  it("is deterministic and leaves its inputs unchanged", () => {
    fc.assert(
      fc.property(side, side, (x, y) => {
        const before = [content(base), content(x), content(y)];
        const first = canonicalJson(merge(base, x, y));
        expect(canonicalJson(merge(base, x, y))).toBe(first);
        expect([content(base), content(x), content(y)]).toEqual(before);
      }),
    );
  });
});

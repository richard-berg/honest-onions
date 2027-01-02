// Target: packages/engines/test/merge.test.ts
// Three-way merge (domain model › Versioning › Three-way merge, #47).
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  Bundle,
  Implementation,
  type InItem,
  canonicalForm,
  canonicalJson,
  parseStrictJson,
} from "@honestonions/recipe-schema";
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
  into: InItem[];
}
const BASE: Parts = {
  flour: "500 g",
  water: "350 g",
  text: "Combine.\nKnead.\nRest.",
  technique: techniqueId("mix"),
  max: "2 d",
  extra: [],
  into: ["flour", "water"],
};
type Edit = (p: Parts) => Parts;

const bread = (p: Parts): Recipe => ({
  implementation: Implementation.parse({
    id: "bread",
    params: { servings: { kind: "scale", default: "4 {serving}" } },
    produces: [{ port: "loaf", product: productId("bread") }],
    nodes: [
      { id: "flour", kind: "input", product: productId("flour"), qty: p.flour },
      { id: "water", kind: "input", product: productId("water"), qty: p.water },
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
const ingredient = (id: string, qty = "10 g") => ({ id, kind: "input", product: productId(id), qty });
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

  it("keeps two intentional draws from the same new ingredient at different positions", () => {
    const draws = set({ into: [{ from: "milk", qty: "4 g" }, "flour", "water", { from: "milk", qty: "6 g" }] });
    const first = make(add("milk"), draws);
    const second = make(add("milk"), draws, set({ flour: "550 g" }));
    const result = merge(base, first, second);
    expect(result.conflicts).toEqual([]);
    expect(content(result.draft)).toBe(content(second));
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

  it("reports an order conflict when the same new draw follows different inputs", () => {
    const first = make(add("milk"), set({ into: ["milk", "flour", "water"] }));
    const last = make(add("milk"));
    const edge = (key: string) => ({ type: "edge", node: "mix", kind: "op", key });
    const original = ["flour", "water"].map(edge);
    const before = [edge("milk"), ...original];
    const after = [...original, edge("milk")];
    for (const [ours, theirs, left, right] of [
      [first, last, before, after],
      [last, first, after, before],
    ] as const) {
      const result = merge(base, ours, theirs);
      expect(result.conflicts).toEqual([
        { class: "order", field: "order of in mix", base: original, ours: left, theirs: right },
      ]);
      expect(result.draft.implementation.nodes.at(-1)).toMatchObject({ in: ["flour", "water"] });
    }
  });

  it.each([
    { position: "first", into: ["milk", "water", "salt"], conflict: true },
    { position: "after water", into: ["water", "milk", "salt"], conflict: false },
  ])("uses the surviving predecessor in each side's own order when milk is $position", ({ into, conflict }) => {
    const original = make(add("salt"));
    const withMilk = (inputs: string[]) => make(add("salt"), add("milk"), set({ into: inputs }));
    const reordered = withMilk(["water", "flour", "milk", "salt"]);
    const removed = withMilk(into);
    for (const result of [merge(original, reordered, removed), merge(original, removed, reordered)]) {
      expect(classes(result)).toEqual(conflict ? ["order"] : []);
      expect(result.draft.implementation.nodes.at(-1)).toMatchObject({ in: conflict ? ["water", "salt"] : into });
    }
  });

  it("dangling-ref: one side removed a node that the other started drawing", () => {
    const brine = { id: "brine", kind: "op", technique: techniqueId("mix"), in: ["salt"], text: "Dissolve." };
    const two = make(set({ extra: [ingredient("salt")] }));
    const drawn = make(set({ extra: [ingredient("salt"), brine] }));
    const r = merge(two, base, drawn);
    expect(classes(r)).toContain("dangling-ref");
  });

  it("invalid: every field merged, but the recipe has a cycle", () => {
    const op = (id: string, after?: string) => ({
      id,
      kind: "op",
      technique: techniqueId("mix"),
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

describe("merge: trying field resolutions", () => {
  const ours = make(set({ flour: "550 g", water: "360 g", max: "3 d" }));
  const theirs = make(set({ flour: "600 g", water: "370 g", text: "Knead well." }));

  it("takes exact choices by entity and field, leaving other conflicts at the base until chosen", () => {
    const before = canonicalJson([base, ours, theirs]);
    const partial = merge(base, ours, theirs, {
      resolveField: (c) => (c.entity?.node === "flour" ? "ours" : undefined),
    });
    expect(partial.conflicts).toMatchObject([{ class: "edit-edit", entity: { node: "water" }, field: "qty" }]);
    expect(content(partial.draft)).toBe(content(make(set({ flour: "550 g", max: "3 d", text: "Knead well." }))));
    const both = merge(base, ours, theirs, { resolveField: (c) => (c.entity?.node === "flour" ? "ours" : "theirs") });
    expect(both.conflicts).toEqual([]);
    expect(content(both.draft)).toBe(
      content(make(set({ flour: "550 g", water: "370 g", max: "3 d", text: "Knead well." }))),
    );
    expect(canonicalJson([base, ours, theirs])).toBe(before);
    expect(classes(merge(base, ours, theirs))).toEqual(["edit-edit", "edit-edit"]);
  });

  it("can choose an absent field without treating it as a skipped choice", () => {
    const named = (name: string) => ({ ...base, implementation: { ...base.implementation, name } });
    const result = merge(named("Bread"), base, named("Loaf"), { resolveField: () => "ours" });
    expect(result.conflicts).toEqual([]);
    expect(content(result.draft)).toBe(content(base));
  });

  it("keeps structural conflicts and reruns recipe checks when all fields have choices", () => {
    const options = { resolveField: () => "theirs" as const };
    expect(classes(merge(base, make(add("salt", "10 g")), make(add("salt", "12 g")), options))).toContain("add-add");
    const checked = merge(base, ours, theirs, {
      ...options,
      check: (draft) => (draft.nodes.some((node) => "qty" in node && node.qty === "600 g") ? ["too much flour"] : []),
    });
    expect(checked.conflicts).toEqual([{ class: "invalid", message: "too much flour" }]);
  });
});

describe("merge: the Lock", () => {
  const tart = Implementation.parse({
    id: "tart",
    params: {},
    produces: [{ port: "out", product: productId("tart") }],
    nodes: [
      {
        id: "shell",
        kind: "use",
        product: productId("shell"),
        qty: "1",
        measured: "after",
        select: { implementation: "shell" },
      },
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

  it("chooses a whole pin and its Lock together, including a bought use with no Lock", () => {
    const bought: Recipe = {
      implementation: Implementation.parse({
        ...tart,
        nodes: tart.nodes.map((node) => ({ ...node, select: { buy: {} } })),
      }),
      lock: {},
    };
    for (const side of ["ours", "theirs"] as const) {
      const trial = merge(at("a"), at("b"), bought, {
        resolveField: (c) => (c.class === "lock" ? side : undefined),
      });
      expect(trial.conflicts).toEqual([]);
      expect(content(trial.draft)).toBe(content(side === "ours" ? at("b") : bought));
    }
  });

  it("checks upgrades to an inactive option under its own Lock", () => {
    const implementation = Implementation.parse({
      ...tart,
      nodes: [
        {
          kind: "choice",
          id: "shell",
          default: "buy",
          options: {
            buy: { product: productId("shell"), qty: "1" },
            make: { product: productId("shell"), qty: "1", measured: "after", select: { implementation: "shell" } },
          },
        },
      ],
    });
    const option = (digit: string) => ({ implementation, lock: { "shell:make": hash(digit) } });
    const descends = (newer: string, older: string) => newer === hash("c") && older === hash("b");
    for (const [left, right] of [
      [option("b"), option("c")],
      [option("c"), option("b")],
    ] as const) {
      expect(classes(merge(option("a"), left, right, { descends }))).toEqual(["lock"]);
      const result = merge(option("a"), left, right, {
        descends,
        compatibleUpgrade: (older, newer) => descends(newer, older),
      });
      expect(result.conflicts).toEqual([]);
      expect(result.draft.lock).toEqual(option("c").lock);
    }
  });

  it("takes only a proven compatible descendant", () => {
    const descends = (newer: string, older: string) => newer === hash("c") && older === hash("b");
    for (const [ours, theirs] of [
      [at("b"), at("c")],
      [at("c"), at("b")],
    ] as const) {
      expect(classes(merge(at("a"), ours, theirs, { descends }))).toEqual(["lock"]);
      expect(classes(merge(at("a"), ours, theirs, { descends, compatibleUpgrade: () => false }))).toEqual(["lock"]);
      const r = merge(at("a"), ours, theirs, { descends, compatibleUpgrade: (older, newer) => descends(newer, older) });
      expect(r.conflicts).toEqual([]);
      expect(r.draft.lock).toEqual({ shell: hash("c") });
    }
  });
});

const RUNS = { seed: 43, numRuns: 100 } as const;

/** Edits that each change a different field, none removing anything. */
const DIFFERENT_FIELDS: Edit[] = [
  set({ flour: "550 g" }),
  set({ water: "360 g" }),
  set({ text: "Combine.\nKnead.\nRest long." }),
  set({ technique: techniqueId("knead") }),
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
      RUNS,
    );
  });

  it.each([
    ["bread", "bread"],
    ["alpha", "beta"],
  ] as const)("keeps our id and swaps the conflicts' sides when swapping %s and %s", (ours, theirs) => {
    const named = (id: string) =>
      side.map(({ implementation, lock }) => ({ implementation: { ...implementation, id }, lock }));
    fc.assert(
      fc.property(named(ours), named(theirs), (x, y) => {
        const one = merge(base, x, y);
        const two = merge(base, y, x);
        expect(one.draft.implementation.id).toBe(ours);
        expect(two.draft.implementation.id).toBe(theirs);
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
      RUNS,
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
      RUNS,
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
      RUNS,
    );
    expect(checked).toBeGreaterThan(0);
  });

  it("is deterministic and leaves its inputs unchanged", () => {
    fc.assert(
      fc.property(side, side, (x, y) => {
        const before = canonicalJson([base, x, y]);
        const first = canonicalJson(merge(base, x, y));
        expect(canonicalJson(merge(base, x, y))).toBe(first);
        expect(canonicalJson([base, x, y])).toBe(before);
      }),
      RUNS,
    );
  });
});

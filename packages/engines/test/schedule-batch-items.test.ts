import { describe, expect, it } from "vitest";
import { Bundle, FORMAT, parseQuantity } from "@honestonions/recipe-schema";
import {
  type CookBatchBinding,
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  resolveEquipment,
} from "../src/core/index.ts";
import {
  type ItemBindings,
  type ItemUse,
  type ScheduleOptions,
  type Timeline,
  combineCooks,
  replan,
  schedule,
  scheduleProblem,
  validateTimeline,
} from "../src/schedule/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const box = equipmentId("box");
const tub = equipmentId("tub");
const stock = productId("stock");
const liner = productId("liner");
const registry = buildEquipmentRegistry([
  { id: box, slug: "box", name: "Box", unattended: true, vessel: true },
  { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true, satisfies: [box] },
]);
const equipment = {
  registry,
  kitchen: resolveEquipment(
    { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count: 2 }, { type: tub }] },
    registry,
  ),
};

function library({ serve = false, vessel = {}, op = {}, slots = {} } = {}) {
  return buildLibrary([
    Bundle.parse({
      format: FORMAT,
      products: [
        { id: stock, name: "Stock", slug: "stock" },
        { id: liner, name: "Liner", slug: "liner" },
      ],
      implementations: [
        {
          id: "portion",
          params: { volume: { kind: "scale", default: "1 L" } },
          produces: [{ port: "out", product: stock }],
          equipment: { vessel: { type: box, ...vessel }, ...slots },
          nodes: [
            { id: "stock", kind: "input", product: stock, qty: "1 L" },
            { id: "liner", kind: "input", product: liner, qty: "1", per_batch: "vessel", scaling: "fixed" },
            {
              id: "pack",
              kind: "op",
              technique: techniqueId("pack"),
              text: "Pack.",
              in: ["stock", "liner"],
              uses: ["vessel"],
              time: { duration: "5 min", attention: "passive" },
              ...op,
            },
            ...(serve
              ? [
                  {
                    id: "serve",
                    kind: "op",
                    technique: techniqueId("serve"),
                    text: "Serve.",
                    in: ["pack"],
                    uses: ["vessel"],
                    time: { duration: "5 min", attention: "passive" },
                  },
                ]
              : []),
          ],
          outputs: { out: { from: serve ? "serve" : "pack" } },
        },
      ],
    }),
  ]);
}
const lib = library();

const portion = (volume = "1 L", source = lib) => expand(source, "portion", { params: { volume } });
const pair = (volume?: string, source = lib) =>
  combineCooks([
    { name: "a", expansion: portion(volume, source) },
    { name: "b", expansion: portion("1 L", source) },
  ]).expansion;
const item = (unit: number, row = 0) => ({ unit, row, usableCapacity: parseQuantity("1 L") });

function options(a: ReturnType<typeof item>[], b: ReturnType<typeof item>[], kitchen = equipment) {
  const operations = new Map<string, CookBatchBinding>();
  for (const [cook, assignments] of [
    ["a", a],
    ["b", b],
  ] as const) {
    operations.set(cook + "/pack", {
      slot: "vessel",
      from: cook + "/stock",
      assignments: assignments.map((unit, i) => ({ ...unit, batch: i + 1 })),
    });
  }
  return { equipment: kitchen, batchBindings: { ...kitchen, confirmed: true, operations } };
}

const idle = { now: -900, done: [], running: [] };

describe("physical batch reservations for a Cook (#132)", () => {
  it("places two demands for the same item back to back even when another item could serve", () => {
    const exp = pair();
    const opts = options([item(0)], [item(0)]);
    expect(exp.issues).toEqual([]);
    const tl = schedule(exp, lib, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => [t.start, t.end])).toEqual([
      [-600, -300],
      [-300, 0],
    ]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
  });

  it("reserves each distinct assigned item over the written duration, even across repeated rounds", () => {
    const exp = pair("21/10 L");
    const a = [item(0), item(1), item(0)];
    const opts = options(a, [item(0, 1)]);
    const tl = schedule(exp, lib, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => [t.node, t.start, t.end, t.resources])).toEqual([
      ["a/pack", -300, 0, [box]],
      ["b/pack", -300, 0, [tub]],
    ]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    expect(scheduleProblem(exp, lib, opts).tasks[0]?.needs).toMatchObject([
      { slot: "a/vessel", units: 2, lanes: [box] },
    ]);
    for (const unit of [0, 1]) {
      const clash = options(a, [item(unit)]);
      expect(schedule(exp, lib, clash).tasks[0]?.end).toBe(-300);
      expect(validateTimeline(exp, lib, tl, clash)).toContain(`b/pack: 0/${unit} is occupied by a/pack`);
    }
  });

  it("rechecks an edited timeline and keeps a running assignment busy, including an overrun", () => {
    const exp = pair();
    const opts = options([item(0)], [item(0)]);
    const separate = options([item(0)], [item(1)]);
    const parallel = schedule(exp, lib, separate);
    expect(parallel.tasks.map((t) => t.start)).toEqual([-300, -300]);
    expect(validateTimeline(exp, lib, parallel, separate)).toEqual([]);
    const issue = "b/pack: 0/0 is occupied by a/pack";
    expect(validateTimeline(exp, lib, parallel, opts)).toContain(issue);
    const next = replan(exp, lib, parallel, { ...idle, now: -150, running: [{ node: "a/pack", start: -500 }] }, opts);
    expect(next.tasks.map((t) => [t.start, t.end])).toEqual([
      [-500, -150],
      [-150, 150],
    ]);
    expect(next.issues).toEqual(["b/pack: ends 2 min 30 s after serving"]);
    const recorded = replan(exp, lib, parallel, { now: 0, done: parallel.tasks, running: [] }, opts);
    expect(recorded.issues).toContain(issue);
  });
});

describe("batch items and the pooled kitchen", () => {
  it("reserves the item's own places exactly once across rows with different holds", () => {
    const mixed = {
      registry,
      kitchen: resolveEquipment(
        {
          format: FORMAT,
          id: "mixed",
          name: "Mixed",
          items: [
            { type: box, count: 2, holds: 3 },
            { type: box, holds: 2 },
          ],
        },
        registry,
      ),
    };
    const exp = pair("21/10 L");
    const opts = options([item(0, 1), item(0), item(0, 1)], [item(1)], mixed);
    const problem = scheduleProblem(exp, lib, opts);
    expect(problem.issues).toEqual(["explicit item bindings require validation after placement"]);
    expect(problem.tasks.map((t) => t.needs)).toEqual([
      [{ slot: "a/vessel", lanes: [box], units: 5, batchItems: ["0/0", "1/0"] }],
      [{ slot: "b/vessel", lanes: [box], units: 3, batchItems: ["0/1"] }],
    ]);
    const tl = schedule(exp, lib, opts);
    expect(tl.tasks.map((t) => t.start)).toEqual([-300, -300]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);

    // Even an unbound operation has to wait when all the physical items are taken.
    const all = options([item(0, 1), item(0), item(1)], [], mixed);
    all.batchBindings.operations.delete("b/pack");
    const pooled = schedule(exp, lib, all);
    expect(pooled.tasks[0]?.end).toBe(-300);
    expect(pooled.issues).toEqual([
      "b/pack: need a scaled input and an explicit item with a usable fill limit for each batch",
    ]);
  });

  it("checks reservations on edited times even if their type is removed and refreshes the lane on replay", () => {
    const exp = pair("2 L");
    const opts = options([item(0), item(0, 1)], [item(1)]);
    const tl = schedule(exp, lib, opts);
    expect(tl.tasks.map((t) => t.resources)).toEqual([[box, tub], [box]]);
    const edited = { ...tl, tasks: tl.tasks.map((t) => ({ ...t, resources: [box] })) };
    expect(validateTimeline(exp, lib, edited, opts)).toEqual([
      "a/pack: batch equipment differs from this Cook's bindings",
    ]);
    expect(replan(exp, lib, edited, idle, opts)).toEqual(tl);
  });

  it("keeps the actual vessels occupied until a consumer using the same slot draws the food", () => {
    const serving = library({ serve: true });
    const exp = pair("1 L", serving);
    const opts = options([item(0)], [item(0)]);
    const tl = schedule(exp, serving, opts);
    const at = new Map([
      ["a/pack", -1200],
      ["b/pack", -900],
      ["a/serve", -600],
      ["b/serve", -300],
    ]);
    const edited = {
      ...tl,
      tasks: tl.tasks.map((t) => ({ ...t, start: at.get(t.node)!, end: at.get(t.node)! + 300 })),
    };
    expect(validateTimeline(exp, serving, edited, opts)).toContain(
      `a/pack: its output waits 5 min in a ${box} that another step needs`,
    );
    expect(validateTimeline(exp, serving, edited, options([item(0)], [item(1)]))).toEqual([]);
  });

  it("distinguishes a missing step from an auxiliary event with the same id", () => {
    const exp = pair();
    const opts = options([item(0)], [item(0)]);
    const tl = schedule(exp, lib, opts);
    const edited = {
      ...tl,
      tasks: tl.tasks.map((t) =>
        t.node === "b/pack" ? { ...t, kind: "clean" as const, target: box, start: -300, end: 0 } : t,
      ),
    };
    const issues = ["b/pack#2: missing task", "b/pack#2: missing task for 0/0"];
    expect(validateTimeline(exp, lib, edited, opts).sort()).toEqual(issues);
    expect(replan(exp, lib, edited, idle, opts).issues.toSorted()).toEqual(issues);
  });
});

describe("batch assignment gaps", () => {
  it("leaves unbound behavior intact and checks current bindings in all entry points", () => {
    const exp = pair();
    const ordinary = schedule(exp, lib, { equipment });
    expect(ordinary.issues).toEqual([]);
    expect(ordinary.tasks.map((t) => t.start)).toEqual([-300, -300]);
    const valid = options([item(0)], [item(0)]);
    const missing = options([item(0)], [item(0)]);
    missing.batchBindings.operations.set("a/pack", {
      slot: "vessel",
      from: "a/stock",
      assignments: [{ batch: 1, row: 0, unit: 0 }],
    });
    const invalid: [ScheduleOptions, string][] = [
      [
        { equipment, batchBindings: { ...valid.batchBindings, confirmed: false } },
        "need this Cook's confirmed equipment snapshot and a valid registry",
      ],
      [options([item(9)], [item(0)]), "batch 1 needs an item in this Cook's inventory"],
      [missing, "need an explicit item and a known usable fill limit for each batch"],
      [options([item(0), item(1)], [item(0)]), "need one assignment per batch (expected 1, received 2)"],
      [
        { batchBindings: valid.batchBindings },
        "batch assignments need the same kitchen snapshot and registry as the schedule",
      ],
      [
        {
          ...valid,
          equipment: { ...equipment, kitchen: { ...equipment.kitchen, items: equipment.kitchen.items.toReversed() } },
        },
        "batch assignments need the same kitchen snapshot and registry as the schedule",
      ],
    ];
    for (const [opts, reason] of invalid) {
      const issue = "a/pack: " + reason;
      expect(schedule(exp, lib, opts).issues).toContain(issue);
      expect(validateTimeline(exp, lib, ordinary, opts)).toContain(issue);
      expect(replan(exp, lib, ordinary, idle, opts).issues).toContain(issue);
      expect(scheduleProblem(exp, lib, opts).issues).toContain(issue);
    }
  });

  it("leaves an oven's numbered heat assignments and unlimited lanes to their existing rules", () => {
    const exp = pair();
    for (const extra of [{ preheat: "5 min" }, { holds: "unlimited" as const }]) {
      const registry = buildEquipmentRegistry([{ id: box, slug: "box", name: "Box", unattended: true, ...extra }]);
      const kitchen = resolveEquipment(
        { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count: 2 }] },
        registry,
      );
      const opts = options([item(0)], [item(1)], { registry, kitchen });
      const ordinary = schedule(exp, lib, { equipment: opts.equipment });
      const tl = schedule(exp, lib, opts);
      expect(tl.tasks).toEqual(ordinary.tasks);
      expect(tl.issues).toContain("a/pack: cannot reserve batch items on heated or unlimited equipment lanes");
      expect(validateTimeline(exp, lib, tl, opts)).toEqual(tl.issues);
    }
  });

  it("does not reserve an ambiguous repeated slot or guess how long untimed work lasts", () => {
    const opts = options([item(0)], [item(1)]);
    const repeated = library({ op: { uses: ["vessel", "vessel"] } });
    const exp = pair("1 L", repeated);
    expect(schedule(exp, repeated, opts).issues).toContain(
      "a/pack: repeated batch slot vessel needs an unambiguous assignment",
    );
    const untimed = library({ op: { time: { attention: "passive" } } });
    const steps = pair("1 L", untimed);
    const tl = schedule(steps, untimed, opts);
    expect(tl.tasks.map((t) => t.end - t.start)).toEqual([0, 0]);
    expect(validateTimeline(steps, untimed, tl, opts)).toContain("a/pack: need a duration to reserve batch items");
  });

  it("reports when the remaining slots compete for a single substitute after reserving two boxes", () => {
    const extra = library({
      slots: { second: { type: box }, third: { type: tub } },
      op: { uses: ["vessel", "second", "third"] },
    });
    const exp = pair("2 L", extra);
    const opts = options([item(0), item(1)], [item(1)]);
    const issue = "a/pack: cannot fit the other equipment slots alongside the assigned batch items";
    const tl = schedule(exp, extra, opts);
    expect(tl.issues).toContain(issue);
    expect(validateTimeline(exp, extra, tl, opts)).toContain(issue);
  });

  it("respects a slot's own minimum count and the operation's stated duration rule", () => {
    const needsTwo = library({ vessel: { count: "2" } });
    const opts = options([item(0)], [item(1)]);
    const exp = pair("1 L", needsTwo);
    const tl = schedule(exp, needsTwo, opts);
    expect(tl.issues).toContain("a/pack: vessel needs 2 distinct items, only 1 assigned");
    const batched = library({
      op: {
        in: [{ from: "stock", timing: true }, "liner"],
        time: { duration: { per: "500 mL", batch: "1 min" }, attention: "passive" },
      },
    });
    const both = pair("1 L", batched);
    expect(schedule(both, batched, opts).tasks.map((t) => t.end - t.start)).toEqual([120, 120]);
  });
});

describe("ordinary items alongside batch equipment", () => {
  const registry = buildEquipmentRegistry([
    { id: box, slug: "box", name: "Box", unattended: true, vessel: true },
    { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true },
  ]);
  const kitchen = resolveEquipment(
    {
      format: FORMAT,
      id: "home",
      name: "Home",
      items: [
        { type: box, count: 2 },
        { type: tub, count: 2 },
      ],
    },
    registry,
  );
  const separate = { registry, kitchen };
  const withSpare = (qty: string, count = 1, serve = false) =>
    library({
      serve,
      vessel: { count: String(count) },
      slots: { spare: { type: tub } },
      op: { in: [{ from: "stock", qty }, "liner"], uses: ["vessel", "spare"] },
    });

  it.each([
    { kind: "zero", qty: "0 L" },
    { kind: "positive", qty: "1 L" },
    {
      kind: "missing",
      qty: "1 L",
      gap: "pack: need a scaled input and an explicit item with a usable fill limit for each batch",
    },
    { kind: "invalid", qty: "1 L", gap: "pack: batch 1 needs an item in this Cook's inventory" },
    { kind: "wrong slot", qty: "1 L", gap: "pack: cannot verify spare as this operation's batch slot" },
    { kind: "too few", qty: "1 L", gap: "pack: vessel needs 2 distinct items, only 1 assigned" },
  ])("retains an ordinary spare's requirement (batch assignment $kind)", ({ kind, qty, gap }) => {
    const source = withSpare(qty, kind === "too few" ? 2 : 1);
    const exp = portion("1 L", source);
    const operations = new Map<string, CookBatchBinding>();
    if (kind !== "missing")
      operations.set("pack", {
        slot: kind === "wrong slot" ? "spare" : "vessel",
        from: "stock",
        assignments: kind === "zero" ? [] : [{ batch: 1, ...item(kind === "invalid" ? 9 : 0) }],
      });
    const items = new Map([["1/0", { type: tub, uses: new Map([["pack", { requires: { tag: "warm" } }]]) }]]);
    const expected = [...(gap ? [gap] : []), "pack: 1/0 needs tag=warm"];
    // Even a substitute that could fill the empty batch slot still
    // belongs to the only remaining ordinary slot.
    for (const inventory of [separate, equipment]) {
      const opts = { equipment: inventory, items, batchBindings: { ...inventory, confirmed: true, operations } };
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual(expected);
      expect(validateTimeline(exp, source, tl, opts)).toEqual(expected);
      expect(replan(exp, source, tl, idle, opts).issues).toEqual(expected);
      const problem = scheduleProblem(exp, source, opts);
      if (gap) expect(problem.issues).toContain(gap);
      const needs = problem.tasks[0]!.needs;
      expect(needs.find((w) => w.slot === "spare")?.batchItems).toEqual(["1/0"]);
      expect(needs.find((w) => w.slot === "vessel")?.batchItems).toEqual(kind === "positive" ? ["0/0"] : undefined);
    }
  });

  it.each(["0 L", "1 L"])("does not let two Cooks occupy the same spare with %s demand", (qty) => {
    const source = withSpare(qty);
    const exp = pair("1 L", source);
    const assigned = (unit: number) => (qty === "1 L" ? [item(unit)] : []);
    const items = new Map([
      [
        "1/0",
        {
          type: tub,
          uses: new Map([
            ["a/pack", {}],
            ["b/pack", {}],
          ]),
        },
      ],
    ]);
    const opts = { ...options(assigned(0), assigned(1), separate), items };
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => t.start)).toEqual([-600, -300]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
    const tasks = tl.tasks.map((t) => ({ ...t, start: -300, end: 0 }));
    const clash = "b/pack: 1/0 is occupied by a/pack";
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toContain(clash);
    expect(replan(exp, source, tl, { now: 0, running: [], done: tasks }, opts).issues).toContain(clash);
  });

  it("carries an ordinary spare's effects and hold across zero-demand steps", () => {
    const source = withSpare("0 L");
    const exp = combineCooks(["a", "b", "c"].map((name) => ({ name, expansion: portion("1 L", source) }))).expansion;
    const bindings = options([], [], separate);
    bindings.batchBindings.operations.set("c/pack", { slot: "vessel", from: "c/stock", assignments: [] });
    const uses = new Map<string, ItemUse>([
      ["a/pack", { effects: { tag: { value: "warm" } }, holdUntil: "b/pack" }],
      ["b/pack", { requires: { tag: "warm" } }],
    ]);
    const opts = {
      ...bindings,
      serveBy: { "a/out": -600, "c/out": -300 },
      items: new Map([["1/0", { type: tub, uses }]]),
    };
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    uses.set("c/pack", {});
    const issue = "c/pack: 1/0 is occupied by a/pack";
    expect(schedule(exp, source, opts).issues).toContain(issue);
    expect(validateTimeline(exp, source, tl, opts)).toContain(issue);
    expect(replan(exp, source, tl, idle, opts).issues).toContain(issue);
  });

  it.each([
    { qty: "0 L", slot: "vessel", assignments: [] },
    {
      qty: "1 L",
      slot: "spare",
      assignments: [{ batch: 1, ...item(0) }],
      gap: "pack: cannot verify spare as this operation's batch slot",
    },
  ])(
    "cannot establish facts on an unassigned batch item by naming it alongside a spare ($qty, $slot)",
    ({ qty, slot, assignments, gap }) => {
      const source = withSpare(qty, 1, true);
      const exp = portion("1 L", source);
      const operations = new Map([["pack", { slot, from: "stock", assignments }]]);
      const items: ItemBindings = new Map([
        [
          "0/0",
          {
            type: box,
            uses: new Map<string, ItemUse>([
              ["pack", { effects: { tag: { value: "full" } } }],
              ["serve", { requires: { tag: "full" } }],
            ]),
          },
        ],
        ["1/0", { type: tub, uses: new Map([["pack", {}]]) }],
      ]);
      const opts = { equipment: separate, items, batchBindings: { ...separate, confirmed: true, operations } };
      const unassigned = "pack: 0/0 needs a checked batch assignment for vessel";
      const expected = [...(gap ? [gap] : []), unassigned, "serve: 0/0 needs tag=full"];
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual(expected);
      expect(validateTimeline(exp, source, tl, opts)).toEqual(expected);
      expect(replan(exp, source, tl, idle, opts).issues).toEqual(expected);
      const problem = scheduleProblem(exp, source, opts);
      expect(problem.issues).toContain(unassigned);
      expect(problem.tasks.find((t) => t.node === "pack")?.needs).toEqual([
        { slot: "vessel", lanes: [box], units: 1 },
        { slot: "spare", lanes: [tub], units: 1, batchItems: ["1/0"] },
      ]);
    },
  );
});

describe("explicit item facts on assigned inventory", () => {
  function state(name: string): ItemBindings {
    return new Map([
      [
        name,
        {
          type: box,
          uses: new Map<string, ItemUse>([
            ["a/pack", { effects: { label: { value: "ready" } }, holdUntil: "b/pack" }],
            ["b/pack", { requires: { label: "ready" } }],
          ]),
        },
      ],
    ]);
  }

  it("preserves explicit facts and checks a third operation against an item held across the gap", () => {
    const exp = combineCooks(["a", "b", "c"].map((name) => ({ name, expansion: portion() }))).expansion;
    const opts = { ...options([item(0)], [item(0)]), items: state("0/0"), serveBy: { "a/out": -600, "c/out": -300 } };
    const use = (unit: number) =>
      opts.batchBindings.operations.set("c/pack", {
        slot: "vessel",
        from: "c/stock",
        assignments: [{ batch: 1, ...item(unit) }],
      });
    use(1);
    const free = schedule(exp, lib, opts);
    expect(free.issues).toEqual([]);
    use(0);
    const issue = "c/pack: 0/0 is occupied by a/pack";
    expect(schedule(exp, lib, opts).issues).toEqual([issue]);
    expect(validateTimeline(exp, lib, free, opts)).toEqual([issue]);
    expect(replan(exp, lib, free, idle, opts).issues).toEqual([issue]);
    expect(opts.items.get("0/0")?.uses.size).toBe(2);
  });

  it("requires an unambiguous item id for facts when a type has multiple physical units", () => {
    const exp = pair();
    const opts = { ...options([item(0)], [item(0)]), items: state("my box"), serveBy: { "a/out": -300 } };
    expect(schedule(exp, lib, opts).issues).toContain(
      "my box: use a snapshot row/unit id for item states on a batch equipment type",
    );
    expect(schedule(exp, lib, { ...opts, items: state("0/1") }).issues).toContain(
      "a/pack: 0/1 differs from the assigned batch items",
    );
    const single = {
      ...equipment,
      kitchen: { ...equipment.kitchen, items: [{ ...equipment.kitchen.items[0]!, count: 1 }] },
    };
    expect(schedule(exp, lib, { ...opts, ...options([item(0)], [item(0)], single) }).issues).toEqual([]);
  });
});

describe("replaying physical items across slots and Cooks", () => {
  const recipe = lib.implementations.get("portion")!;
  const serving = library({ serve: true }).implementations.get("portion")!;
  const ordinary = { ...recipe, id: "ordinary", nodes: [recipe.nodes[0], { ...recipe.nodes[2], in: ["stock"] }] };

  function together(...implementations: unknown[]) {
    const source = buildLibrary([
      Bundle.parse({
        format: FORMAT,
        products: [...lib.products.values()],
        implementations,
      }),
    ]);
    expect(source.issues).toEqual([]);
    return source;
  }

  it.each([
    { slot: "cold/vessel", nested: false },
    { slot: "cold/vessel", nested: true },
    { slot: "/cold.vessel/~1 #2 %2F", nested: true },
  ])("checks the complete local batch slot $slot in its own scope (nested $nested)", ({ slot, nested }) => {
    for (const zero of [true, false]) {
      const packed = {
        ...recipe,
        equipment: { [slot]: { type: box }, next: { type: box } },
        nodes: [
          recipe.nodes[0],
          { ...recipe.nodes[1], per_batch: slot },
          { ...recipe.nodes[2], uses: [slot], in: [{ from: "stock", qty: zero ? "0 L" : "1 L" }, "liner"] },
          { ...serving.nodes[3], uses: ["next"] },
        ],
        outputs: { out: { from: "serve" } },
      };
      const parent = {
        ...recipe,
        id: "meal",
        nodes: [
          { ...recipe.nodes[0], id: "cold", kind: "use", measured: "after", select: { implementation: "portion" } },
        ],
        outputs: { out: { from: "cold" } },
      };
      const source = together(packed, parent);
      const exp = nested
        ? combineCooks([{ name: "lunch", expansion: expand(source, "meal") }]).expansion
        : portion("1 L", source);
      expect(exp.issues).toEqual([]);
      const prefix = nested ? "lunch/cold/" : "";
      const pack = prefix + "pack";
      const serve = prefix + "serve";
      const opts = cleaningOptions(2, 1);
      opts.batchBindings.operations.set(pack, {
        slot,
        from: prefix + "stock",
        assignments: zero ? [] : [{ batch: 1, ...item(0) }],
      });
      opts.items.set("0/1", {
        type: box,
        uses: new Map<string, ItemUse>([
          [pack, { effects: { tag: { value: "warm" } } }],
          [serve, { requires: { tag: "warm" } }],
        ]),
      });
      const tl = schedule(exp, source, opts);
      const issues = [
        zero
          ? `${pack}: 0/1 needs a checked batch assignment for ${prefix}${slot}`
          : `${pack}: 0/1 differs from the assigned batch items`,
        `${serve}: 0/1 needs tag=warm`,
      ];
      for (const check of [
        tl.issues,
        validateTimeline(exp, source, tl, opts),
        replan(exp, source, tl, idle, opts).issues,
      ]) {
        for (const issue of issues) expect(check).toContain(issue);
      }
      const need = scheduleProblem(exp, source, opts).tasks.find((t) => t.node === pack)?.needs[0];
      expect(need?.slot).toBe(prefix + slot);
      expect(need?.batchItems).toEqual(zero ? undefined : ["0/0"]);
    }
  });

  it("distinguishes a literal cold/vessel from the vessel in a child recipe called cold", () => {
    const source = together(recipe, {
      ...recipe,
      id: "meal",
      equipment: { "cold/vessel": { type: box } },
      nodes: [
        { ...recipe.nodes[0], id: "cold", kind: "use", measured: "after", select: { implementation: "portion" } },
        { ...recipe.nodes[2], id: "serve", in: ["cold"], uses: ["cold/vessel"] },
      ],
      outputs: { out: { from: "serve" } },
    });
    const exp = combineCooks([{ name: "lunch", expansion: expand(source, "meal") }]).expansion;
    expect(exp.issues).toEqual([]);
    const opts = cleaningOptions(2, 1);
    opts.batchBindings.operations.set("lunch/cold/pack", {
      slot: "vessel",
      from: "lunch/cold/stock",
      assignments: [{ batch: 1, ...item(0) }],
    });
    opts.items.set("0/0", { type: box, uses: new Map([["lunch/serve", {}]]) });
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.map((t) => t.kind)).toEqual(["step", "clean", "step"]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
  });

  it("keeps a generated wash separate from a literal slot of the same name", () => {
    const slot = "clean@" + box;
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, [slot]: { type: box } },
      nodes: [
        ...recipe.nodes,
        { ...serving.nodes[3], uses: [slot] },
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "extra", in: ["more"], uses: [slot] },
      ],
      outputs: { out: { from: "serve" } },
    });
    const exp = portion("1 L", source);
    const opts = cleaningOptions(2, 1);
    opts.batchBindings.operations.set("pack", {
      slot: "vessel",
      from: "stock",
      assignments: [{ batch: 1, ...item(0) }],
    });
    opts.items.set("0/0", {
      type: box,
      uses: new Map([
        ["serve", {}],
        ["extra", {}],
      ]),
    });
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    // A generated wash cannot supply food that waits for serving.
    const starts: Record<string, number> = { pack: -1080, [slot]: -780, extra: -660, serve: -300 };
    const tasks = tl.tasks.map((t) => {
      const start = starts[t.node]!;
      return { ...t, start, end: start + t.end - t.start };
    });
    expect(tasks).toHaveLength(4);
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual([]);
  });

  const residue = { vessel: "cold/vessel" };
  it.each([
    { ref: "pack", out: { residue } },
    { ref: "pack.residue", out: { residue } },
    { ref: "pack.residue", out: { residue, extra: {} } },
    { ref: "pack", out: { residue, extra: {} }, error: "lunch/pack: specify which output supplies this draw" },
    { ref: "pack.missing", out: { residue }, error: "lunch/pack.missing: no such output port" },
    {
      ref: "pack",
      out: { residue: { vessel: 42 } },
      error: "lunch/pack: the output must name a vessel used by the step",
    },
    {
      ref: "pack.residue",
      out: { residue: { vessel: "none" } },
      error: "lunch/pack.residue: the output must name a vessel used by the step",
    },
  ])("matches the literal vessel only on an identifiable output ($ref, $out)", ({ ref, out, error }) => {
    const slot = residue.vessel;
    const source = together({
      ...recipe,
      equipment: { [slot]: { type: box }, vessel: { type: box }, next: { type: box }, other: { type: box } },
      nodes: [
        recipe.nodes[0],
        { ...recipe.nodes[1], per_batch: slot },
        { ...recipe.nodes[2], uses: [slot, "vessel"], out },
        // Skipping this step forwards its input. An unknown port can
        // reach the same producer without identifying a valid draw.
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "repack", uses: ["next", "other"], in: ["more", ref] },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = combineCooks([{ name: "lunch", expansion: portion("1 L", source) }]).expansion;
    const opts = cleaningOptions(2, 1);
    const assignments = [{ batch: 1, ...item(0) }];
    opts.batchBindings.operations.set("lunch/pack", { slot, from: "lunch/stock", assignments });
    opts.batchBindings.operations.set("lunch/repack", { slot: "next", from: "lunch/more", assignments });
    opts.items.set("0/1", {
      type: box,
      uses: new Map([
        ["lunch/pack", {}],
        ["lunch/repack", {}],
      ]),
    });
    const tl = schedule(exp, source, opts);
    const problem = scheduleProblem(exp, source, opts);
    const washes = problem.tasks.filter((t) => t.cleaning);
    expect(washes.flatMap((t) => t.needs.flatMap((w) => w.batchItems ?? [])).sort()).toEqual(
      error ? ["0/0", "0/1"] : ["0/1"],
    );
    const issues = error ? [error] : [];
    if (error) expect(problem.issues).toContain(error);
    expect(tl.issues).toEqual(issues);
    expect(validateTimeline(exp, source, tl, opts)).toEqual(issues);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
  });

  it.each(["0/0", "blue"])("rejects multiple names for a sole item, starting with %s", (first) => {
    const source = together({ ...serving, id: "normal", nodes: [...ordinary.nodes, serving.nodes[3]] });
    const exp = expand(source, "normal");
    const kitchen = resolveEquipment({ format: FORMAT, id: "home", name: "Home", items: [{ type: box }] }, registry);
    const bindings: ItemBindings = new Map([
      [first, { type: box, uses: new Map([["pack", {}]]) }],
      ["silver", { type: box, uses: new Map([["serve", { requires: { tag: "full" } }]]) }],
    ]);
    const issue = "0/0: use one name for this item across all its uses";
    for (const items of [bindings, new Map([...bindings].reverse())]) {
      const opts = {
        equipment: { registry, kitchen },
        batchBindings: { confirmed: true, registry, kitchen, operations: new Map() },
        items,
      };
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toContain(issue);
      expect(scheduleProblem(exp, source, opts).issues).toContain(issue);
      expect(validateTimeline(exp, source, tl, opts)).toContain(issue);
      expect(replan(exp, source, tl, idle, opts).issues).toContain(issue);
    }
  });

  it("requires the ordinary recipient to occupy the type of the tracked substitute", () => {
    const source = together(serving);
    const exp = combineCooks([{ name: "a", expansion: portion("1 L", source) }]).expansion;
    const uses = new Map<string, ItemUse>([
      ["a/pack", { effects: { tag: { value: "full" } }, holdUntil: "a/serve" }],
      ["a/serve", { requires: { tag: "full" } }],
    ]);
    const opts = { ...options([item(0, 1)], []), items: new Map([["1/0", { type: tub, uses }]]) };
    opts.batchBindings.operations.delete("b/pack");
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.map((t) => t.resources)).toEqual([[tub], [tub]]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
    const edited = { ...tl, tasks: tl.tasks.map((t) => (t.node === "a/serve" ? { ...t, resources: [box] } : t)) };
    expect(validateTimeline(exp, source, edited, opts)).toEqual([
      "a/serve: batch equipment differs from this Cook's bindings",
      "a/serve: 1/0 differs from the scheduled equipment",
      "a/pack: 1/0 cannot be held until a/serve",
    ]);
    expect(replan(exp, source, edited, idle, opts)).toEqual(tl);
  });

  it("reserves a reusable substitute even for a slot normally filled by a consumable", () => {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, consumable: true },
      { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true, satisfies: [box] },
    ]);
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: tub, count: 2 }] },
      registry,
    );
    const exp = pair();
    const opts = options([item(0)], [item(0)], { registry, kitchen });
    const tl = schedule(exp, lib, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => [t.start, t.end, t.resources])).toEqual([
      [-600, -300, [tub]],
      [-300, 0, [tub]],
    ]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    expect(replan(exp, lib, tl, idle, opts)).toEqual(tl);
    const unbound = schedule(exp, lib, { equipment: opts.equipment });
    expect(unbound.tasks.map((t) => t.resources)).toEqual([[], []]);
    expect(validateTimeline(exp, lib, unbound, opts)).toContain("b/pack: 0/0 is occupied by a/pack");
  });

  it("allows ordinary slots to share places once the sole item is released", () => {
    const source = together(recipe, ordinary);
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      ...["b", "c"].map((name) => ({ name, expansion: expand(source, "ordinary") })),
    ]).expansion;
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: box, holds: 3 }] },
      registry,
    );
    const opts = { ...options([item(0)], [], { registry, kitchen }), serveBy: { "a/out": -300 } };
    opts.batchBindings.operations.delete("b/pack");
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.map((t) => [t.node, t.start, t.end])).toEqual([
      ["a/pack", -600, -300],
      ["b/pack", -300, 0],
      ["c/pack", -300, 0],
    ]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
    // An exclusive item explicitly tracked by the Cook still counts every use.
    const items = new Map([["0/0", { type: box, uses: new Map([["a/pack", {}]]) }]]);
    expect(schedule(exp, source, { ...opts, items }).issues).toEqual(["c/pack: 0/0 is occupied by b/pack"]);
  });

  it("washes the assigned item between ordered slots even with a clean spare", () => {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
    ]);
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, second: { type: box } },
      nodes: [
        ...recipe.nodes,
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "repack", in: ["more"], after: ["pack"], uses: ["second"] },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = portion("1 L", source);
    function bindings(unit: number, count = 2) {
      const kitchen = resolveEquipment(
        { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count, holds: 2 }] },
        registry,
      );
      const operations = new Map([
        ["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] }],
        ["repack", { slot: "second", from: "more", assignments: [{ batch: 1, ...item(unit) }] }],
      ]);
      return { equipment: { registry, kitchen }, batchBindings: { confirmed: true, registry, kitchen, operations } };
    }
    expect(schedule(exp, source, bindings(1)).tasks.map((t) => t.kind)).toEqual(["step", "step"]);
    for (const count of [1, 2]) {
      const opts = bindings(0, count);
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([]);
      expect(tl.tasks.map((t) => [t.kind, t.end - t.start])).toEqual([
        ["step", 300],
        ["clean", 60],
        ["step", 300],
      ]);
      expect(scheduleProblem(exp, source, opts).tasks.find((t) => t.cleaning)?.needs).toEqual([
        { slot: "clean@" + box, lanes: [box], batchItems: ["0/0"], units: 2 },
      ]);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
      const edited = { ...tl, tasks: tl.tasks.filter((t) => t.kind !== "clean") };
      expect(validateTimeline(exp, source, edited, opts)).toContain("clean@" + box + ": missing cleaning step");
    }

    // An independent slot can fall between the two in rank order. Its use
    // cannot remove a cleaning required by an actual recipe dependency.
    const mixed = together(source.implementations.get("portion"), { ...recipe, id: "other" });
    const togetherExp = combineCooks([
      { name: "a", expansion: portion("1 L", mixed) },
      { name: "b", expansion: expand(mixed, "other") },
    ]).expansion;
    const shared = options([item(0)], [item(0)], bindings(0).equipment);
    shared.batchBindings.operations.set("a/repack", {
      slot: "second",
      from: "a/more",
      assignments: [{ batch: 1, ...item(0) }],
    });
    const sharedPlan = schedule(togetherExp, mixed, shared);
    expect(sharedPlan.issues).toEqual([]);
    expect(sharedPlan.tasks.filter((t) => t.kind === "clean").map((t) => t.node)).toEqual(["clean@" + box]);
    expect(validateTimeline(togetherExp, mixed, sharedPlan, shared)).toEqual([]);
    expect(replan(togetherExp, mixed, sharedPlan, { ...idle, now: -1500 }, shared)).toEqual(sharedPlan);

    // A declared handoff on this item needs no wash, even when another is available.
    const items = new Map([
      [
        "0/0",
        {
          type: box,
          uses: new Map<string, ItemUse>([
            ["pack", { holdUntil: "repack" }],
            ["repack", {}],
          ]),
        },
      ],
    ]);
    const held = schedule(exp, source, { ...bindings(0), items });
    expect(held.issues).toEqual([]);
    expect(held.tasks.map((t) => t.kind)).toEqual(["step", "step"]);
    // A checked assignment already names the recipient. There is no extra
    // fact to supply when that task has no effects or requirements.
    const direct = {
      ...bindings(0),
      items: new Map([["0/0", { type: box, uses: new Map([["pack", { holdUntil: "repack" }]]) }]]),
    };
    expect(schedule(exp, source, direct)).toEqual(held);
    expect(validateTimeline(exp, source, held, direct)).toEqual([]);
    expect(replan(exp, source, held, idle, direct)).toEqual(held);
    expect(schedule(exp, source, { ...direct, ...bindings(1) }).issues).toContain(
      "pack: 0/0 cannot be held until repack",
    );

    // Only repeated units need a wash, once apiece, with the places of their own row.
    const kitchen = resolveEquipment(
      {
        format: FORMAT,
        id: "mixed",
        name: "Mixed",
        items: [
          { type: box, count: 2, holds: 2 },
          { type: box, holds: 3 },
        ],
      },
      registry,
    );
    for (const unit of [0, 1]) {
      const operations = new Map([
        [
          "pack",
          {
            slot: "vessel",
            from: "stock",
            assignments: [
              { batch: 1, ...item(0) },
              { batch: 2, ...item(0, 1) },
            ],
          },
        ],
        [
          "repack",
          {
            slot: "second",
            from: "more",
            assignments: [
              { batch: 1, ...item(unit) },
              { batch: 2, ...item(0, 1) },
            ],
          },
        ],
      ]);
      const opts = {
        equipment: { registry, kitchen },
        batchBindings: { confirmed: true, registry, kitchen, operations },
      };
      const both = portion("2 L", source);
      const tl = schedule(both, source, opts);
      expect(tl.issues).toEqual([]);
      const washed = scheduleProblem(both, source, opts)
        .tasks.filter((t) => t.cleaning)
        .flatMap((t) => t.needs.map((w) => [w.batchItems, w.units]));
      expect(washed).toEqual([...(unit ? [] : [[["0/0"], 2]]), [["1/0"], 3]]);
      expect(validateTimeline(both, source, tl, opts)).toEqual([]);
      expect(replan(both, source, tl, idle, opts)).toEqual(tl);
    }
  });

  function adding(draws: readonly unknown[], { after = false, reuseFirst = false, two = false, phase = "" } = {}) {
    const step = { ...recipe.nodes[2], time: { duration: "1 min", attention: "passive" } };
    const storage = phase
      ? [
          {
            condition: "fridge",
            max: "2 h",
            [phase]: {
              technique: techniqueId("chill"),
              text: "Chill.",
              time: { duration: "1 min", attention: "passive" },
            },
          },
        ]
      : undefined;
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, other: { type: box }, spare: { type: tub } },
      nodes: [
        { ...recipe.nodes[0], qty: two ? "2 L" : "1 L" },
        recipe.nodes[1],
        {
          ...step,
          storage,
          uses: ["vessel", "spare"],
          out: { supply: { qty: "1 L", vessel: "vessel" }, extra: { vessel: "spare" } },
        },
        ...(phase
          ? [
              {
                ...step,
                id: "wait",
                after: ["pack"],
                uses: [],
                in: [],
                time: { duration: "15 min", attention: "passive" },
              },
            ]
          : []),
        { ...recipe.nodes[0], id: "second" },
        {
          ...step,
          id: "serve",
          time: { duration: "6 min", attention: "passive" },
          in: ["second", ...draws],
          after: phase ? ["wait"] : after ? ["pack"] : [],
        },
        { ...recipe.nodes[0], id: "third" },
        { ...step, id: "reuse", uses: ["other"], in: ["third"], ...(reuseFirst && { after: ["pack"] }) },
        ...(reuseFirst
          ? [{ ...step, id: "rest", uses: [], in: ["reuse"], time: { duration: "2 min", attention: "passive" } }]
          : []),
        { ...step, id: "finish", uses: [], in: ["serve", reuseFirst ? "rest" : "reuse"] },
      ],
      outputs: { out: { from: "finish" } },
    });
    const exp = portion("1 L", source);
    expect(exp.issues).toEqual([]);
    const operations = new Map<string, CookBatchBinding>();
    const assign = (op: string, slot: string, from: string, ...units: number[]) =>
      operations.set(op, { slot, from, assignments: units.map((unit, i) => ({ batch: i + 1, ...item(unit) })) });
    assign("pack", "vessel", "stock", ...(two ? [0, 1] : [0]));
    assign("serve", "vessel", "second", 1);
    assign("reuse", "other", "third", 0);
    const opts = { equipment, batchBindings: { confirmed: true, ...equipment, operations } };
    return { exp, source, opts, assign };
  }

  // A one-minute packing step, a six-minute consumer, and a
  // one-minute use of the first container by a different slot.
  function duringDraw(tl: Timeline, { pack = -600, serve = -420, reuse = -360 } = {}) {
    const starts: Record<string, number> = { pack, serve, reuse, finish: -60 };
    return tl.tasks.map((t) => {
      const start = starts[t.node]!;
      return { ...t, start, end: t.node === "serve" ? -60 : start + t.end - t.start };
    });
  }

  const supply = "pack.supply";
  const late = { from: supply, interject: { at: "4 min" } };
  const repeated = { from: supply, interject: { every: "3 min" } };

  it("reports another use after the consumer starts and before its addition", () => {
    const { exp, source, opts } = adding([late], { reuseFirst: true });
    const tl = schedule(exp, source, opts);
    const problem = [`pack: its output waits 1 min in a ${box} that another step needs`];
    expect(tl.tasks.find((t) => t.node === "serve")?.additions).toEqual([{ from: "pack", at: -180, cost: 15 }]);
    expect(tl.issues).toEqual(problem);
    expect(validateTimeline(exp, source, tl, opts)).toEqual(problem);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
    expect(replan(exp, source, tl, { now: 0, done: tl.tasks, running: [] }, opts).issues).toEqual(problem);
  });

  it.each([
    { case: "when starting", draws: [supply], wait: 0 },
    { case: "at a fixed offset", draws: [late], wait: 6 },
    { case: "with explicit ordering", draws: [late], after: true, wait: 6 },
    {
      case: "with an earlier portion",
      draws: [
        { from: supply, qty: "500 mL" },
        { ...late, qty: "500 mL" },
      ],
      wait: 6,
    },
    { case: "before the end", draws: [{ from: supply, interject: { before: "end", for: "2 min" } }], wait: 6 },
    { case: "at a percentage", draws: [{ from: supply, interject: { at: "50 %" } }], wait: 5 },
    { case: "with repeated additions", draws: [repeated], wait: 8 },
    {
      case: "with a later draw from a different port",
      draws: [supply, { from: "pack.extra", interject: { at: "4 min" } }],
      wait: 0,
    },
  ])("keeps an assigned vessel until its own final food draw $case", ({ draws, after, wait }) => {
    const { exp, source, opts } = adding(draws, { after: after ?? false });
    const tl = schedule(exp, source, opts);
    const tasks = duringDraw(tl);
    const expected = wait ? [`pack: its output waits ${wait} min in a ${box} that another step needs`] : [];
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
    expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
    if (!wait) return;
    const draw = -540 + wait * 60;
    // A final addition can use the cook before the food enters.
    for (const at of [draw - 1, draw]) {
      const edited = tasks.map((t) => (t.node === "reuse" ? { ...t, start: at, end: at } : t));
      expect(validateTimeline(exp, source, { ...tl, tasks: edited }, opts)).toEqual(at === draw ? [] : expected);
    }
  });

  it("follows an addition before the actual end of a stretched step", () => {
    const { exp, source, opts } = adding([{ from: supply, interject: { before: "end", for: "2 min" } }]);
    const tl = schedule(exp, source, opts);
    const tasks = duringDraw(tl, { pack: -660, serve: -540, reuse: -240 });
    const expected = [`pack: its output waits 7 min in a ${box} that another step needs`];
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
    expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
  });

  it.each([true, false])(
    "counts the receiving item's own use once and protects any other assigned vessel (two items %s)",
    (two) => {
      const { exp, source, opts, assign } = adding([repeated], { two });
      assign("serve", "vessel", "second", 0);
      assign("reuse", "other", "third", 1);
      const tl = schedule(exp, source, opts);
      const tasks = duringDraw(tl, { reuse: -120 });
      const expected = two ? [`pack: its output waits 8 min in a ${box} that another step needs`] : [];
      expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
      expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
    },
  );

  it.each(["enter", "exit"])("keeps late draws through a storage %s step", (phase) => {
    const { exp, source, opts } = adding([late], { phase });
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.some((t) => t.kind === "storage" && t.phase === phase)).toBe(true);
    const tasks = tl.tasks.map((t) => (t.node === "reuse" ? { ...t, start: -360, end: -300 } : t));
    const expected = [`pack: its output waits 19 min in a ${box} that another step needs`];
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
    expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
  });

  it("checks the late draw of an ordinary assigned recipient and leaves pooled waits alone", () => {
    const { exp, source, opts } = adding([late], { reuseFirst: true });
    opts.batchBindings.operations.delete("serve");
    const items = new Map([["0/1", { type: box, uses: new Map([["serve", {}]]) }]]);
    const tracked = { ...opts, items };
    const tl = schedule(exp, source, tracked);
    expect(tl.issues).toEqual([`pack: its output waits 1 min in a ${box} that another step needs`]);
    expect(validateTimeline(exp, source, tl, tracked)).toEqual(tl.issues);
    expect(replan(exp, source, tl, idle, tracked)).toEqual(tl);
    expect(validateTimeline(exp, source, tl, { equipment })).toEqual([]);
  });

  it.each(["enter", "exit"])("keeps the original batch hold over a storage %s step", (phase) => {
    const storage = [
      {
        condition: "fridge",
        max: "2 h",
        [phase]: { technique: techniqueId("chill"), text: "Chill.", time: { duration: "1 min", attention: "passive" } },
      },
    ];
    const source = together(
      {
        ...serving,
        nodes: [
          ...serving.nodes.slice(0, 2),
          { ...serving.nodes[2], storage },
          {
            id: "rest",
            kind: "op",
            technique: techniqueId("rest"),
            text: "Rest.",
            after: ["pack"],
            time: { duration: "15 min", attention: "passive" },
          },
          { ...serving.nodes[3], after: ["rest"] },
        ],
      },
      ordinary,
    );
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      { name: "b", expansion: expand(source, "ordinary") },
    ]).expansion;
    const opts = {
      ...options([item(0)], []),
      serveBy: { "b/out": -600 },
      items: new Map([["0/0", { type: box, uses: new Map([["b/pack", {}]]) }]]),
    };
    opts.batchBindings.operations.delete("b/pack");
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.some((t) => t.kind === "storage" && t.phase === phase)).toBe(true);
    expect(tl.issues).toEqual([`a/pack: its output waits 15 min in a ${box} that another step needs`]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual(tl.issues);
    expect(replan(exp, source, tl, { ...idle, now: -3600 }, opts)).toEqual(tl);
    // With no spare capacity both the type and the item checks find this same wait.
    const kitchen = resolveEquipment({ format: FORMAT, id: "one", name: "One", items: [{ type: box }] }, registry);
    const sole = { ...opts, equipment: { registry, kitchen }, batchBindings: { ...opts.batchBindings, kitchen } };
    const shifted = { ...tl, tasks: tl.tasks.map((t) => (t.node === "b/pack" ? { ...t, start: -900, end: -600 } : t)) };
    expect(validateTimeline(exp, source, shifted, sole)).toEqual(tl.issues);
    expect(replan(exp, source, tl, { now: 0, done: shifted.tasks, running: [] }, sole).issues).toEqual(tl.issues);
  });

  it("clears facts and holds from an item replaced by a different type on the only slot", () => {
    const exp = pair();
    const items: ItemBindings = new Map([
      [
        "0/0",
        {
          type: box,
          uses: new Map<string, ItemUse>([
            ["a/pack", { effects: { tag: { value: "full" } }, holdUntil: "b/pack" }],
            ["b/pack", { requires: { tag: "full" } }],
          ]),
        },
      ],
    ]);
    const opts = { ...options([item(0, 1)], [item(0)]), serveBy: { "a/out": -300 }, items };
    const tl = schedule(exp, lib, opts);
    const issues = ["a/pack: 0/0 differs from the assigned batch items", "b/pack: 0/0 needs tag=full"];
    expect(tl.issues).toEqual(issues);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual(issues);
    expect(replan(exp, lib, tl, idle, opts).issues).toEqual(issues);
    const onlyTubs = { ...opts, ...options([item(0, 1)], [item(0, 1)]) };
    expect(schedule(exp, lib, onlyTubs).issues).toContain(issues[0]);
  });

  it("rejects a stale extra lane and refreshes the resources after dropping a substitute", () => {
    const exp = pair("2 L");
    const original = schedule(exp, lib, options([item(0), item(0, 1)], [item(1)]));
    const changed = options([item(0), item(0)], [item(1)]);
    expect(validateTimeline(exp, lib, original, changed)).toEqual([
      "a/pack: batch equipment differs from this Cook's bindings",
    ]);
    expect(replan(exp, lib, original, idle, changed)).toEqual(schedule(exp, lib, changed));
  });

  it.each([true, false])("checks a named user during an inferred vessel hold (another batch %s)", (anotherBatch) => {
    const source = together(serving, ordinary);
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      { name: "b", expansion: expand(source, anotherBatch ? "portion" : "ordinary") },
    ]).expansion;
    const intruder = anotherBatch ? "b/serve" : "b/pack";
    const opts = {
      ...options([item(0)], [item(1)]),
      items: new Map([
        [
          "0/0",
          {
            type: box,
            uses: new Map([
              [intruder, {}],
              ["a/serve", {}],
            ]),
          },
        ],
      ]),
    };
    if (!anotherBatch) opts.batchBindings.operations.delete("b/pack");
    const tl = schedule(exp, source, opts);
    const order = ["a/pack", "b/pack", ...(anotherBatch ? ["b/serve"] : []), "a/serve"];
    const tasks = tl.tasks.map((t) => {
      const start = 300 * (order.indexOf(t.node) - order.length);
      return { ...t, start, end: start + 300 };
    });
    const edited = { ...tl, tasks };
    const issue = `a/pack: its output waits ${anotherBatch ? 10 : 5} min in a ${box} that another step needs`;
    expect(validateTimeline(exp, source, edited, opts)).toContain(issue);
    expect(replan(exp, source, edited, { now: 0, done: tasks, running: [] }, opts).issues).toContain(issue);
    const free = { ...opts, items: new Map([["0/1", { type: box, uses: new Map([[intruder, {}]]) }]]) };
    expect(validateTimeline(exp, source, edited, free)).toEqual([]);
    // Even an instantaneous item effect inside the wait needs that vessel.
    const instant = tasks.map((t) => (t.node === intruder ? { ...t, start: t.start + 150, end: t.start + 150 } : t));
    expect(validateTimeline(exp, source, { ...tl, tasks: instant }, opts)).toContain(issue);
    expect(replan(exp, source, tl, { now: 0, done: instant, running: [] }, opts).issues).toContain(issue);
  });

  it.each([
    { producer: true, during: true },
    { producer: true, during: false },
    { producer: false, during: true },
    { producer: false, during: false },
  ])(
    "uses the named vessel throughout an inferred wait (batch producer $producer, batch inside $during)",
    ({ producer, during }) => {
      const normal = { ...serving, id: "normal", nodes: [...ordinary.nodes, serving.nodes[3]] };
      const source = together(serving, ordinary, normal, { ...recipe, id: "bare" });
      const exp = combineCooks([
        { name: "a", expansion: expand(source, producer ? "portion" : "normal") },
        { name: "b", expansion: expand(source, during ? "bare" : "ordinary") },
      ]).expansion;
      const issue = `a/pack: its output waits 5 min in a ${box} that another step needs`;
      for (const unit of [0, 1]) {
        const vessel = new Map<string, ItemUse>([
          ["a/pack", {}],
          ["a/serve", {}],
        ]);
        const spare = new Map<string, ItemUse>();
        (unit ? spare : vessel).set("b/pack", { effects: { tag: { value: "used" } } });
        const declared: ItemBindings = new Map([
          ["0/0", { type: box, uses: vessel }],
          ["0/1", { type: box, uses: spare }],
        ]);
        const opts = { ...options([item(0)], [item(unit)]), items: declared };
        if (!producer) opts.batchBindings.operations.delete("a/pack");
        if (!during) opts.batchBindings.operations.delete("b/pack");
        const tl = schedule(exp, source, opts);
        expect(tl.issues).toEqual([]);
        for (const instant of [false, true]) {
          const tasks = tl.tasks.map((t) => {
            const start = t.node === "a/pack" ? -900 : t.node === "a/serve" ? -300 : instant ? -450 : -600;
            return { ...t, start, end: start + (instant && t.node === "b/pack" ? 0 : 300) };
          });
          const expected = unit ? [] : [issue];
          expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
          expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
          if (!producer && !during)
            expect(validateTimeline(exp, source, { ...tl, tasks }, { equipment, items: declared })).toEqual([]);
        }
      }
    },
  );

  function portions(ordered = false) {
    const serve = serving.nodes[3];
    return together(
      {
        ...ordinary,
        id: "portion",
        nodes: [
          ordinary.nodes[0],
          { ...ordinary.nodes[1], out: { supply: { qty: "1 L" } } },
          { ...serve, id: "serve_b", in: [{ from: "pack.supply", qty: "500 mL" }] },
          {
            ...serve,
            id: "serve_a",
            in: [{ from: "pack.supply", qty: "500 mL" }],
            ...(ordered && { after: ["serve_b"] }),
          },
          { ...serve, id: "finish", uses: undefined, in: ["serve_b", "serve_a"] },
        ],
        outputs: { out: { from: "finish" } },
      },
      ordinary,
    );
  }

  it.each([true, false])("keeps a vessel for two chained portion draws (batch producer %s)", (batch) => {
    const source = portions();
    const exp = portion("1 L", source);
    expect(exp.issues).toEqual([]);
    const operations = new Map<string, CookBatchBinding>();
    if (batch) operations.set("pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] });
    const uses = new Map<string, ItemUse>([
      ["pack", { holdUntil: "serve_b", effects: { label: { value: "ready" } } }],
      ["serve_b", { holdUntil: "serve_a", requires: { label: "ready" } }],
      ["serve_a", { requires: { label: "ready" } }],
    ]);
    const opts = {
      equipment,
      batchBindings: { confirmed: true, ...equipment, operations },
      items: new Map([["0/0", { type: box, uses }]]),
    };
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.map((t) => t.node)).toEqual(["pack", "serve_b", "serve_a", "finish"]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, { ...idle, now: -1800 }, opts)).toEqual(tl);
    const tasks = tl.tasks.map((t) => (t.node === "serve_a" ? { ...t, start: -900, end: -600 } : t));
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toContain("serve_b: 0/0 is occupied by serve_a");
  });

  it.each([1, 3])("allows successive ordinary draws from the sole assigned vessel (holds %s)", (holds) => {
    const source = portions(true);
    const exp = portion("1 L", source);
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: box, holds }] },
      registry,
    );
    const operations = new Map([["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] }]]);
    const opts = {
      equipment: { registry, kitchen },
      batchBindings: { registry, kitchen, confirmed: true, operations },
    };
    const draws = scheduleProblem(exp, source, opts).tasks.filter((t) => t.node.startsWith("serve_"));
    expect(draws.map((t) => t.needs)).toEqual(
      [0, 1].map(() => [{ slot: "vessel", lanes: [box], units: holds, batchItems: ["0/0"] }]),
    );
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, { ...idle, now: -1800 }, opts)).toEqual(tl);
    const items = new Map([
      [
        "0/0",
        {
          type: box,
          uses: new Map([
            ["serve_b", {}],
            ["serve_a", {}],
          ]),
        },
      ],
    ]);
    expect(schedule(exp, source, { ...opts, items })).toEqual(tl);
  });

  it.each(["after", "missing batch", "invalid batch"])(
    "does not assign a sole vessel through an unresolved or ordering-only edge (%s)",
    (variant) => {
      const source = together({
        ...serving,
        nodes: [
          ...recipe.nodes,
          { ...recipe.nodes[0], id: "more" },
          ...(variant === "missing batch" ? [{ ...recipe.nodes[1], id: "extra" }] : []),
          {
            ...serving.nodes[3],
            after: ["pack"],
            in: variant === "after" ? ["more"] : variant === "missing batch" ? ["pack", "extra"] : ["pack"],
          },
        ],
      });
      const exp = portion("1 L", source);
      expect(exp.issues).toEqual([]);
      const kitchen = resolveEquipment(
        { format: FORMAT, id: "home", name: "Home", items: [{ type: box, holds: 3 }] },
        registry,
      );
      const operations = new Map<string, CookBatchBinding>([
        ["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] }],
      ]);
      if (variant === "invalid batch")
        operations.set("serve", { slot: "vessel", from: "more", assignments: [{ batch: 1, ...item(0) }] });
      const opts = {
        equipment: { registry, kitchen },
        batchBindings: { registry, kitchen, confirmed: true, operations },
      };
      const problem = scheduleProblem(exp, source, opts);
      expect(problem.tasks.find((t) => t.node === "serve")?.needs).toEqual([
        { slot: "vessel", lanes: [box], units: 1 },
      ]);
      const tl = schedule(exp, source, opts);
      if (variant === "after") expect(tl.issues).toEqual([]);
      else expect(tl.issues.length).toBeGreaterThan(0);
      expect(validateTimeline(exp, source, tl, opts)).toEqual(tl.issues);
      expect(replan(exp, source, tl, idle, opts).issues).toEqual(tl.issues);
    },
  );

  it.each([true, false])("reserves the waits before and between portion draws (explicit order %s)", (ordered) => {
    const source = portions(ordered);
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      { name: "b", expansion: expand(source, "ordinary") },
    ]).expansion;
    expect(exp.issues).toEqual([]);
    // Leave out explicit holds so these checks exercise the inferred waits.
    for (const unit of [0, 1]) {
      const uses = new Map([
        ["a/pack", {}],
        ["a/serve_a", {}],
        ["a/serve_b", {}],
      ]);
      const spare = new Map<string, ItemUse>();
      (unit ? spare : uses).set("b/pack", {});
      const items: ItemBindings = new Map([
        ["0/0", { type: box, uses }],
        ["0/1", { type: box, uses: spare }],
      ]);
      const opts = { equipment, batchBindings: { confirmed: true, ...equipment, operations: new Map() }, items };
      const tl = schedule(exp, source, opts);
      for (const when of [-1500, -900])
        for (const instant of [true, false]) {
          const starts = new Map([
            ["a/pack", -1800],
            ["a/serve_b", -1200],
            ["a/serve_a", -600],
            ["a/finish", -300],
            ["b/pack", when],
          ]);
          const tasks = tl.tasks.map((t) => {
            const start = starts.get(t.node)!;
            return t.node === "b/pack" && instant
              ? { ...t, start: start + 150, end: start + 150 }
              : { ...t, start, end: start + 300 };
          });
          const expected = unit ? [] : [`a/pack: its output waits 5 min in a ${box} that another step needs`];
          expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
          expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
        }
    }
  });

  it("keeps the remaining assigned vessels occupied while one serves a portion", () => {
    const source = portions();
    const exp = combineCooks([
      { name: "a", expansion: portion("2 L", source) },
      { name: "b", expansion: expand(source, "ordinary") },
    ]).expansion;
    const kitchen = resolveEquipment(
      {
        format: FORMAT,
        id: "mixed",
        name: "Mixed",
        items: [
          { type: box, holds: 3 },
          { type: box, count: 2, holds: 2 },
        ],
      },
      registry,
    );
    const bound = options([item(0), item(0, 1)], [], { registry, kitchen });
    bound.batchBindings.operations.delete("b/pack");
    for (const unit of [0, 1]) {
      const items: ItemBindings = new Map([
        [
          "0/0",
          {
            type: box,
            uses: new Map([
              ["a/serve_b", {}],
              ["a/serve_a", {}],
            ]),
          },
        ],
        [`1/${unit}`, { type: box, uses: new Map([["b/pack", {}]]) }],
      ]);
      const opts = { ...bound, items };
      const tl = schedule(exp, source, opts);
      const starts = new Map([
        ["a/pack", -1200],
        ["a/serve_b", -900],
        ["a/serve_a", -600],
        ["a/finish", -300],
        ["b/pack", -900],
      ]);
      const tasks = tl.tasks.map((t) => ({ ...t, start: starts.get(t.node)!, end: starts.get(t.node)! + 300 }));
      const expected = unit ? [] : [`a/pack: its output waits 5 min in a ${box} that another step needs`];
      expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
      expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toEqual(expected);
    }
  });

  it("honours the named ordinary producer when placing a batch during a rest", () => {
    const rest = {
      id: "rest",
      kind: "op",
      technique: techniqueId("rest"),
      text: "Rest.",
      after: ["pack"],
      time: { duration: "5 min", attention: "passive" },
    };
    const source = together(recipe, {
      ...serving,
      id: "normal",
      nodes: [...ordinary.nodes, rest, { ...serving.nodes[3], after: ["rest"] }],
    });
    const exp = combineCooks([
      { name: "a", expansion: expand(source, "normal") },
      { name: "b", expansion: portion("1 L", source) },
    ]).expansion;
    for (const unit of [0, 1]) {
      const items = new Map([
        [
          "0/0",
          {
            type: box,
            uses: new Map([
              ["a/pack", {}],
              ["a/serve", {}],
            ]),
          },
        ],
      ]);
      const opts = { ...options([], [item(unit)]), items, serveBy: { "b/out": -300 } };
      opts.batchBindings.operations.delete("a/pack");
      const tl = schedule(exp, source, opts);
      expect(validateTimeline(exp, source, tl, opts)).toEqual(tl.issues);
      expect(replan(exp, source, tl, { ...idle, now: -1800 }, opts)).toEqual(tl);
      const pack = tl.tasks.find((t) => t.node === "b/pack")!;
      const hold = tl.tasks.find((t) => t.node === "a/pack")!;
      if (unit) {
        expect(pack.start).toBe(hold.end);
        expect(tl.issues).toEqual([]);
      } else if (pack.end > hold.end)
        expect(tl.issues).toContain(`a/pack: its output waits 5 min in a ${box} that another step needs`);
    }
  });

  it("restores a spare omitted from the timeline or required by a change of assignment", () => {
    const source = library({ slots: { spare: { type: box } }, op: { uses: ["vessel", "spare"] } });
    const exp = portion("2 L", source);
    const opts = (unit: number) => ({
      equipment,
      batchBindings: {
        confirmed: true,
        ...equipment,
        operations: new Map([
          [
            "pack",
            {
              slot: "vessel",
              from: "stock",
              assignments: [
                { batch: 1, ...item(0) },
                { batch: 2, ...item(unit) },
              ],
            },
          ],
        ]),
      },
    });
    const original = schedule(exp, source, opts(0));
    const correct = schedule(exp, source, opts(1));
    expect(original.tasks[0]?.resources).toEqual([box]);
    expect(correct.tasks[0]?.resources).toEqual([box, tub]);
    for (const stale of [original, { ...correct, tasks: correct.tasks.map((t) => ({ ...t, resources: [box] })) }]) {
      expect(validateTimeline(exp, source, stale, opts(1))).toEqual([
        "pack: batch equipment differs from this Cook's bindings",
      ]);
      expect(replan(exp, source, stale, idle, opts(1))).toEqual(correct);
    }
  });

  it.each([
    { first: true, second: false, exception: "none" },
    { first: false, second: true, exception: "none" },
    { first: false, second: false, exception: "none" },
    { first: true, second: false, exception: "handoff" },
    { first: true, second: false, exception: "residue" },
  ])(
    "cleans ordered slots on the same tracked item (batches $first and $second, exception $exception)",
    ({ first, second, exception }) => {
      const registry = buildEquipmentRegistry([
        { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
      ]);
      const kitchen = resolveEquipment(
        { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count: 2 }] },
        registry,
      );
      const residue = exception === "residue";
      const source = together({
        ...recipe,
        equipment: { ...recipe.equipment, second: { type: box } },
        nodes: [
          ordinary.nodes[0],
          { ...ordinary.nodes[1], ...(residue && { out: { residue: { vessel: "vessel" } } }) },
          { ...recipe.nodes[0], id: "more" },
          {
            ...recipe.nodes[2],
            id: "repack",
            in: residue ? ["more", "pack.residue"] : ["more"],
            after: ["pack"],
            uses: ["second"],
          },
        ],
        outputs: { out: { from: "repack" } },
      });
      const exp = portion("1 L", source);
      expect(exp.issues).toEqual([]);
      const operations = new Map<string, CookBatchBinding>();
      const assignments = [{ batch: 1, ...item(0) }];
      if (first) operations.set("pack", { slot: "vessel", from: "stock", assignments });
      if (second) operations.set("repack", { slot: "second", from: "more", assignments });
      const uses = new Map<string, ItemUse>([
        ["pack", exception === "handoff" ? { holdUntil: "repack" } : {}],
        ["repack", {}],
      ]);
      const items = new Map([["0/0", { type: box, uses }]]);
      const opts = {
        equipment: { registry, kitchen },
        batchBindings: { confirmed: true, registry, kitchen, operations },
        items,
      };
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([]);
      expect(tl.tasks.map((t) => t.kind)).toEqual(exception === "none" ? ["step", "clean", "step"] : ["step", "step"]);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
      expect(schedule(exp, source, { equipment: opts.equipment, items }).tasks.map((t) => t.kind)).toEqual([
        "step",
        "step",
      ]);
    },
  );

  it.each(["vessel", "spare", "neither"])("exempts only the item holding the residue from %s", (which) => {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
      { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true, clean: "1 min" },
    ]);
    const kitchen = resolveEquipment(
      {
        format: FORMAT,
        id: "home",
        name: "Home",
        items: [
          { type: box, count: 2 },
          { type: tub, count: 2 },
        ],
      },
      registry,
    );
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, spare: { type: tub }, next: { type: box }, other: { type: tub } },
      nodes: [
        ...recipe.nodes.slice(0, 2),
        {
          ...recipe.nodes[2],
          uses: ["vessel", "spare"],
          ...(which !== "neither" && { out: { residue: { vessel: which } } }),
        },
        { ...recipe.nodes[0], id: "more" },
        {
          ...recipe.nodes[2],
          id: "repack",
          uses: ["next", "other"],
          after: ["pack"],
          in: which === "neither" ? ["more"] : ["more", "pack.residue"],
        },
      ],
      outputs: { out: { from: "repack" } },
    });
    // The output port names the local slot, even in a combined Cook.
    const exp = combineCooks([{ name: "a", expansion: portion("1 L", source) }]).expansion;
    expect(exp.issues).toEqual([]);
    const assignments = [{ batch: 1, ...item(0) }];
    const operations = new Map([
      ["a/pack", { slot: "vessel", from: "a/stock", assignments }],
      ["a/repack", { slot: "next", from: "a/more", assignments }],
    ]);
    const opts = {
      equipment: { registry, kitchen },
      batchBindings: { registry, kitchen, confirmed: true, operations },
      items: new Map([
        [
          "1/0",
          {
            type: tub,
            uses: new Map([
              ["a/pack", {}],
              ["a/repack", {}],
            ]),
          },
        ],
      ]),
    };
    const tl = schedule(exp, source, opts);
    const expected = which === "neither" ? [box, tub] : which === "vessel" ? [tub] : [box];
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.flatMap((t) => (t.kind === "clean" ? [t.target] : [])).sort()).toEqual(expected.sort());
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.kind !== "clean") };
    for (const type of expected)
      expect(validateTimeline(exp, source, edited, opts)).toContain("clean@" + type + ": missing cleaning step");

    // A pooled second slot still has to reuse its only tub. Residue on
    // the assigned box cannot remove that wash.
    const one = resolveEquipment(
      { format: FORMAT, id: "one", name: "One", items: [{ type: box, count: 2 }, { type: tub }] },
      registry,
    );
    const mixed = { equipment: { registry, kitchen: one }, batchBindings: { ...opts.batchBindings, kitchen: one } };
    const reused = schedule(exp, source, mixed);
    expect(reused.issues).toEqual([]);
    expect(reused.tasks.flatMap((t) => (t.kind === "clean" ? [t.target] : [])).sort()).toEqual(expected.sort());
    expect(validateTimeline(exp, source, reused, mixed)).toEqual([]);
    expect(replan(exp, source, reused, idle, mixed)).toEqual(reused);
  });

  it("reports an ordinary assignment split across separate recipe rounds", () => {
    const [, pack] = ordinary.nodes;
    const source = together({
      ...ordinary,
      id: "portion",
      equipment: { vessel: { type: box, count: "2", two_rounds: { first: "pack", last: "rest", counts: ["1", "1"] } } },
      nodes: [
        ordinary.nodes[0],
        { ...pack, id: "source", uses: undefined, storage: [{ max: "1 h" }] },
        { ...pack, in: ["source"] },
        { ...pack, id: "rest", in: ["pack"] },
        { ...pack, id: "finish", in: ["rest"], uses: undefined },
      ],
      outputs: { out: { from: "finish" } },
    });
    const exp = portion("1 L", source);
    const kitchen = resolveEquipment({ format: FORMAT, id: "home", name: "Home", items: [{ type: box }] }, registry);
    const items = new Map([["0/0", { type: box, uses: new Map([["pack", {}]]) }]]);
    const opts = {
      equipment: { kitchen, registry },
      batchBindings: { kitchen, registry, confirmed: true, operations: new Map() },
      items,
    };
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.map((t) => t.node)).toContain("pack#2");
    const issue = "pack: cannot reserve tracked items across separate recipe rounds";
    expect(tl.issues).toContain(issue);
    expect(validateTimeline(exp, source, tl, opts)).toContain(issue);
    expect(replan(exp, source, tl, idle, opts).issues).toContain(issue);
  });

  it("requires the confirmed inventory even when only ordinary steps have item bindings", () => {
    const source = together({ ...ordinary, id: "portion" });
    const exp = portion("1 L", source);
    const items = new Map([["0/0", { type: box, uses: new Map([["pack", {}]]) }]]);
    const bindings = { ...equipment, confirmed: true, operations: new Map() };
    for (const batchBindings of [
      { ...bindings, confirmed: false },
      { ...bindings, kitchen: { ...bindings.kitchen } },
    ]) {
      const opts = { equipment, batchBindings, items };
      const tl = schedule(exp, source, opts);
      const issues = ["tracked items need the same confirmed kitchen snapshot and registry as the schedule"];
      expect(tl.issues).toEqual(issues);
      expect(validateTimeline(exp, source, tl, opts)).toEqual(issues);
      expect(replan(exp, source, tl, idle, opts).issues).toEqual(issues);
    }
  });

  it("keeps a clipped ordinary equipment minimum unresolved on replay", () => {
    const source = together({ ...ordinary, id: "portion", equipment: { vessel: { type: box, count: "2" } } });
    const exp = portion("1 L", source);
    const kitchen = resolveEquipment({ format: FORMAT, id: "home", name: "Home", items: [{ type: box }] }, registry);
    const items = new Map([["0/0", { type: box, uses: new Map([["pack", {}]]) }]]);
    const opts = {
      equipment: { registry, kitchen },
      batchBindings: { registry, kitchen, confirmed: true, operations: new Map() },
      items,
    };
    const shortage = ["vessel: needs 2 box, the kitchen has 1"];
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual(shortage);
    expect(validateTimeline(exp, source, tl, opts)).toEqual(shortage);
    expect(replan(exp, source, tl, idle, opts).issues).toEqual(shortage);
    expect(scheduleProblem(exp, source, opts).tasks.flatMap((t) => t.needs)).toEqual([
      { slot: "vessel", lanes: [box], units: 1 },
    ]);
    const shared = resolveEquipment(
      { format: FORMAT, id: "shared", name: "Shared", items: [{ type: box, holds: 2 }] },
      registry,
    );
    const withPlaces = {
      ...opts,
      equipment: { registry, kitchen: shared },
      batchBindings: { ...opts.batchBindings, kitchen: shared },
    };
    const missing = ["pack: need a tracked item for each of the 2 places in vessel"];
    const other = schedule(exp, source, withPlaces);
    expect(other.issues).toEqual(missing);
    expect(validateTimeline(exp, source, other, withPlaces)).toEqual(missing);
    expect(replan(exp, source, other, idle, withPlaces).issues).toEqual(missing);
  });

  it("retains the combined shortage when another slot takes the first box", () => {
    const source = together({
      ...ordinary,
      id: "portion",
      equipment: { first: { type: box }, vessel: { type: box, count: "2" } },
      nodes: [ordinary.nodes[0], { ...ordinary.nodes[1], uses: ["first", "vessel"] }],
    });
    const exp = portion("1 L", source);
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count: 2 }] },
      registry,
    );
    const opts = {
      equipment: { registry, kitchen },
      batchBindings: { registry, kitchen, confirmed: true, operations: new Map() },
      items: new Map([["0/0", { type: box, uses: new Map([["pack", {}]]) }]]),
    };
    const tl = schedule(exp, source, opts);
    const shortage = "first, vessel: needs 3 box, the kitchen has 2";
    expect(tl.issues).toContain(shortage);
    expect(validateTimeline(exp, source, tl, opts)).toContain(shortage);
    expect(replan(exp, source, tl, idle, opts).issues).toContain(shortage);
    expect(scheduleProblem(exp, source, opts).tasks.flatMap((t) => t.needs.flatMap((w) => w.batchItems ?? []))).toEqual(
      [],
    );
  });

  it.each([
    ["2000000001/2000000000 per {guest}", 2],
    ["1999999999/2000000000 per {guest}", 1],
    ["1 per {guest}", 1],
    ["9007199254740993/9007199254740992", 2],
  ] as const)("rounds up the exact equipment count %s", (count, units) => {
    const source = together({
      ...recipe,
      params: { guests: { kind: "scale", default: "1 {guest}" } },
      equipment: { vessel: { type: box, count } },
    });
    const exp = expand(source, "portion");
    expect(exp.issues).toEqual([]);
    const operations = new Map([["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] }]]);
    const opts = { equipment, batchBindings: { ...equipment, confirmed: true, operations } };
    const tl = schedule(exp, source, opts);
    const expected = units === 1 ? [] : ["pack: vessel needs 2 distinct items, only 1 assigned"];
    expect(tl.issues).toEqual(expected);
    expect(validateTimeline(exp, source, tl, opts)).toEqual(expected);
    expect(replan(exp, source, tl, idle, opts).issues).toEqual(expected);
    expect(scheduleProblem(exp, source, { equipment }).tasks.flatMap((t) => t.needs.map((w) => w.units))).toEqual([
      units,
    ]);
  });

  it("reports an ambiguous or incomplete ordinary assignment without guessing a slot", () => {
    const slots = { spare: { type: box } };
    const uses = new Map([["pack", {}]]);
    const items = new Map([["0/0", { type: box, uses }]]);
    const opts = { equipment, batchBindings: { ...equipment, confirmed: true, operations: new Map() }, items };
    for (const [extra, issue] of [
      [true, "pack: 0/0 could fill several slots, need an unambiguous assignment"],
      [false, "pack: need a tracked item for each of the 2 places in vessel"],
    ] as const) {
      const source = together({
        ...ordinary,
        id: "portion",
        equipment: extra ? { ...recipe.equipment, ...slots } : { vessel: { type: box, count: "2" } },
        nodes: [ordinary.nodes[0], { ...ordinary.nodes[1], uses: extra ? ["vessel", "spare"] : ["vessel"] }],
      });
      const exp = portion("1 L", source);
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([issue]);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([issue]);
      expect(replan(exp, source, tl, idle, opts).issues).toEqual([issue]);
      expect(
        scheduleProblem(exp, source, opts)
          .tasks.flatMap((t) => t.needs)
          .some((w) => w.batchItems),
      ).toBe(false);
    }
  });

  function cleaningOptions(count = 3, holds = 2) {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
    ]);
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count, holds }] },
      registry,
    );
    return {
      equipment: { registry, kitchen },
      batchBindings: { registry, kitchen, confirmed: true, operations: new Map<string, CookBatchBinding>() },
      items: new Map<string, { type: string; uses: Map<string, ItemUse> }>(),
    };
  }

  it.each([
    { boxes: 1, tubs: 1, first: true, last: false, expected: ["1/0"] },
    { boxes: 1, tubs: 1, first: false, last: true, expected: ["1/0"] },
    { boxes: 2, tubs: 2, first: true, last: true, expected: ["0/0", "0/1", "1/0", "1/1"] },
    { boxes: 1, tubs: 2, first: true, last: false, expected: [] },
  ])(
    "reserves each spare through a substitution and its wash ($boxes boxes, $tubs tubs, $first, $last)",
    ({ boxes, tubs, first, last, expected }) => {
      const registry = buildEquipmentRegistry([
        { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
        { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true, clean: "1 min", satisfies: [box] },
      ]);
      const kitchen = resolveEquipment(
        {
          format: FORMAT,
          id: "home",
          name: "Home",
          items: [
            { type: box, count: boxes },
            { type: tub, count: tubs },
          ],
        },
        registry,
      );
      const spare = { type: box, count: first && last ? "3" : "1" };
      const source = together({
        ...recipe,
        equipment: { vessel: { type: first ? box : tub }, next: { type: last ? box : tub }, spare, extra: spare },
        nodes: [
          recipe.nodes[0],
          { ...recipe.nodes[2], in: ["stock"], uses: first ? ["vessel", "spare"] : ["vessel"] },
          { ...recipe.nodes[0], id: "more" },
          {
            ...recipe.nodes[2],
            id: "repack",
            in: ["more"],
            after: ["pack"],
            uses: last ? ["next", "extra"] : ["next"],
          },
        ],
        outputs: { out: { from: "repack" } },
      });
      const exp = portion("1 L", source);
      const operations = new Map([
        ["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0, first ? 0 : 1) }] }],
        ["repack", { slot: "next", from: "more", assignments: [{ batch: 1, ...item(0, last ? 0 : 1) }] }],
      ]);
      const opts = {
        equipment: { registry, kitchen },
        batchBindings: { registry, kitchen, confirmed: true, operations },
      };
      const problem = scheduleProblem(exp, source, opts);
      const washes = problem.tasks.filter((t) => t.cleaning);
      expect(washes.flatMap((t) => t.needs.flatMap((w) => w.batchItems ?? [])).sort()).toEqual(expected);
      const ids = (path: string) =>
        problem.tasks.find((t) => t.node === path)!.needs.flatMap((w) => w.batchItems ?? []);
      expect(
        ids("pack")
          .filter((id) => ids("repack").includes(id))
          .sort(),
      ).toEqual(expected);
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([]);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, { ...idle, now: -1800 }, opts)).toEqual(tl);
      for (const wash of washes) {
        const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== wash.node) };
        expect(validateTimeline(exp, source, edited, opts)).toContain(wash.node + ": missing cleaning step");
      }
    },
  );

  it("leaves the only tub for a simultaneous tub-only slot", () => {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
      { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true, clean: "1 min", satisfies: [box] },
    ]);
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count: 2 }, { type: tub }] },
      registry,
    );
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, spare: { type: box }, only: { type: tub }, next: { type: box } },
      nodes: [
        ...recipe.nodes.slice(0, 2),
        { ...recipe.nodes[2], uses: ["vessel", "spare", "only"] },
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "repack", in: ["more"], uses: ["next"], after: ["pack"] },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = portion("1 L", source);
    const operations = new Map([
      ["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] }],
      ["repack", { slot: "next", from: "more", assignments: [{ batch: 1, ...item(1) }] }],
    ]);
    const opts = {
      equipment: { registry, kitchen },
      batchBindings: { registry, kitchen, confirmed: true, operations },
    };
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => t.node)).toEqual(["pack", "clean@" + box, "repack"]);
    expect(scheduleProblem(exp, source, opts).tasks.find((t) => t.cleaning)?.needs[0]?.batchItems).toEqual(["0/1"]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
  });

  it.each([
    { count: 1, holds: 2, demand: 2 },
    { count: 1000000, holds: 1, demand: 1000000 },
  ])("reports a pooled demand that cannot be assigned for cleaning ($demand places)", ({ count, holds, demand }) => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, spare: { type: box, count: String(demand) } },
      nodes: [...recipe.nodes, { ...recipe.nodes[2], id: "last", in: [], uses: ["spare"], after: ["pack"] }],
      outputs: { out: { from: "last" } },
    });
    const exp = portion("1 L", source);
    const opts = cleaningOptions(count, holds);
    opts.batchBindings.operations.set("pack", {
      slot: "vessel",
      from: "stock",
      assignments: [{ batch: 1, ...item(0) }],
    });
    const issue = "last: cannot identify the items to wash for spare, supply explicit item assignments";
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toContain(issue);
    expect(scheduleProblem(exp, source, opts).issues).toContain(issue);
    expect(validateTimeline(exp, source, tl, opts)).toContain(issue);
    expect(replan(exp, source, tl, idle, opts).issues).toContain(issue);

    // With no clean time the demand still draws places from the pool.
    const plain = {
      registry,
      kitchen: resolveEquipment(
        { format: FORMAT, id: "plain", name: "Plain", items: [{ type: box, count, holds }] },
        registry,
      ),
    };
    const unwashed = { equipment: plain, batchBindings: { ...opts.batchBindings, ...plain } };
    expect(scheduleProblem(exp, source, unwashed).tasks.find((t) => t.node === "last")?.needs).toEqual([
      { slot: "spare", lanes: [box], units: demand },
    ]);
    expect(schedule(exp, source, unwashed).issues).toEqual([]);
  });

  it("keeps both uses of a pooled slot on either side of an assigned item", () => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, spare: { type: box, count: "2" } },
      nodes: [
        recipe.nodes[0],
        { ...recipe.nodes[2], id: "first", in: [], uses: ["spare"] },
        { ...recipe.nodes[2], in: ["stock"], after: ["first"] },
        { ...recipe.nodes[2], id: "last", in: [], uses: ["spare"], after: ["pack"] },
      ],
      outputs: { out: { from: "last" } },
    });
    const exp = portion("1 L", source);
    const opts = cleaningOptions(2, 1);
    opts.batchBindings.operations.set("pack", {
      slot: "vessel",
      from: "stock",
      assignments: [{ batch: 1, ...item(0) }],
    });
    const tl = schedule(exp, source, opts);
    const clean = "clean@" + box;
    expect(tl.tasks.map((t) => t.node)).toEqual(["first", clean, "pack", clean + "#2", "last"]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, { ...idle, now: -1500 }, opts)).toEqual(tl);
  });

  it("uses the washed item even when another operation competes for it", () => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, spare: { type: box }, other: { type: box }, next: { type: box } },
      nodes: [
        recipe.nodes[0],
        { ...recipe.nodes[2], in: ["stock"], uses: ["vessel", "spare"] },
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "compete", in: ["more"], uses: ["other"] },
        { ...recipe.nodes[2], id: "repack", in: [], uses: ["next"], after: ["pack"] },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = portion("1 L", source);
    const opts = cleaningOptions(2, 1);
    const assignments = [{ batch: 1, ...item(0) }];
    opts.batchBindings.operations.set("pack", { slot: "vessel", from: "stock", assignments });
    opts.batchBindings.operations.set("compete", { slot: "other", from: "more", assignments });
    const problem = scheduleProblem(exp, source, opts);
    const washed = problem.tasks.find((t) => t.cleaning)!.needs[0]!.batchItems;
    expect(washed).toEqual(["0/0"]);
    expect(problem.tasks.find((t) => t.node === "repack")?.needs[0]?.batchItems).toEqual(washed);
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, { ...idle, now: -1500 }, opts)).toEqual(tl);
    const { start, end } = tl.tasks.find((t) => t.node === "repack")!;
    const tasks = tl.tasks.map((t) => (t.node === "compete" ? { ...t, start, end } : t));
    const issue = "repack: 0/0 is occupied by compete";
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toContain(issue);
    expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toContain(issue);
  });

  it.each([
    { residue: "vessel", explicit: false },
    { residue: "vessel", explicit: true },
    { residue: "spare", explicit: false },
    { residue: "spare", explicit: true },
  ])("holds only the vessel supplying residue from $residue (explicit spare $explicit)", ({ residue, explicit }) => {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, vessel: true },
      { id: tub, slug: "tub", name: "Tub", unattended: true, vessel: true },
    ]);
    const kitchen = resolveEquipment(
      { format: FORMAT, id: "home", name: "Home", items: [{ type: box }, { type: tub }] },
      registry,
    );
    const uses = ["vessel", "spare"];
    const source = together(
      {
        ...recipe,
        equipment: { ...recipe.equipment, spare: { type: tub } },
        nodes: [
          ...recipe.nodes.slice(0, 2),
          { ...recipe.nodes[2], uses, out: { residue: { vessel: residue } } },
          { ...recipe.nodes[2], id: "rest", in: [], uses: undefined, after: ["pack"] },
          { ...recipe.nodes[2], id: "finish", in: ["pack.residue"], uses, after: ["rest"] },
        ],
        outputs: { out: { from: "finish" } },
      },
      { ...ordinary, equipment: { vessel: { type: tub } } },
    );
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      { name: "b", expansion: expand(source, "ordinary") },
    ]).expansion;
    const claims = new Map([["b/pack", {}]]);
    if (explicit) for (const p of ["a/pack", "a/finish"]) claims.set(p, {});
    const opts = {
      ...options([item(0)], [], { registry, kitchen }),
      items: new Map([["1/0", { type: tub, uses: claims }]]),
    };
    opts.batchBindings.operations.delete("b/pack");
    const tl = schedule(exp, source, opts);
    const tasks = tl.tasks.map((t) => {
      const start = t.node === "a/pack" ? -900 : t.node === "a/finish" ? -300 : -600;
      return { ...t, start, end: start + 300 };
    });
    const wait = "a/pack: its output waits 5 min in a " + tub + " that another step needs";
    const expected = residue === "spare" ? [wait] : [];
    expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toEqual(expected);
    expect(replan(exp, source, tl, { now: 0, running: [], done: tasks }, opts).issues).toEqual(expected);
    // Leave wholly pooled scheduling's existing vessel inference intact.
    expect(validateTimeline(exp, source, { ...tl, tasks }, { equipment: opts.equipment })).toEqual([wait]);
  });

  it("keeps a matching slot name free when the only input is residue from another vessel", () => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, spare: { type: box }, extra: { type: box } },
      nodes: [
        recipe.nodes[0],
        { ...recipe.nodes[2], in: ["stock"], uses: ["vessel", "spare"], out: { residue: { vessel: "spare" } } },
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "repack", in: ["more", "pack.residue"], uses: ["vessel", "extra"] },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = portion("1 L", source);
    const opts = cleaningOptions();
    opts.batchBindings.operations.set("pack", {
      slot: "vessel",
      from: "stock",
      assignments: [{ batch: 1, ...item(0) }],
    });
    opts.batchBindings.operations.set("repack", {
      slot: "vessel",
      from: "more",
      assignments: [{ batch: 1, ...item(1) }],
    });
    opts.items.set("0/1", { type: box, uses: new Map([["pack", {}]]) });
    opts.items.set("0/0", { type: box, uses: new Map([["repack", {}]]) });
    const tl = schedule(exp, source, opts);
    expect(tl.tasks.map((t) => t.node)).toEqual(["pack", "clean@" + box, "repack"]);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
  });

  it.each([
    { spare: "spare", count: 1 },
    { spare: "zspare", count: 1 },
    { spare: "spare", count: 2 },
    { spare: "zspare", count: 2 },
  ])("washes each box used alongside a fixed item ($count places in $spare)", ({ spare, count }) => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, [spare]: { type: box, count: String(count) }, other: { type: box } },
      nodes: [
        ...recipe.nodes.slice(0, 2),
        { ...recipe.nodes[2], uses: ["vessel", spare] },
        { ...recipe.nodes[0], id: "more", qty: `${count} L` },
        { ...recipe.nodes[2], id: "repack", in: ["more"], uses: ["other"], after: ["pack"] },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = portion("1 L", source);
    const assignments = Array.from({ length: count }, (_, i) => ({ batch: i + 1, ...item(i + 1) }));
    for (const extra of [0, 1]) {
      const opts = cleaningOptions(count + 1 + extra, 1);
      const { operations } = opts.batchBindings;
      operations.set("pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] });
      operations.set("repack", { slot: "other", from: "more", assignments });
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([]);
      const washes = scheduleProblem(exp, source, opts).tasks.filter((t) => t.cleaning);
      // Fresh, untracked items can serve first. The rest must come from
      // the recipient's named boxes, never the one fixed on the same step.
      expect(washes.map((t) => t.needs.flatMap((w) => w.batchItems ?? []))).toEqual(
        assignments.slice(0, count - extra).map(({ unit }) => [`0/${unit}`]),
      );
      expect(tl.tasks.map((t) => t.kind)).toEqual(["step", ...washes.map(() => "clean"), "step"]);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
      for (const wash of washes) {
        const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== wash.node) };
        const issue = wash.node + ": missing cleaning step";
        expect(validateTimeline(exp, source, edited, opts)).toContain(issue);
        expect(replan(exp, source, edited, idle, opts).issues).toContain(issue);
      }
    }
  });

  it.each(["spare", "zspare"])("follows the same spare slot through changes of the fixed box (%s)", (spare) => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, [spare]: { type: box }, other: { type: box } },
      nodes: [
        ...recipe.nodes.slice(0, 2),
        { ...recipe.nodes[2], uses: ["vessel", spare] },
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "repack", in: ["more"], uses: [spare, "other"], after: ["pack"] },
        { ...recipe.nodes[0], id: "last" },
        { ...recipe.nodes[2], id: "finish", in: ["last"], uses: ["vessel", spare], after: ["repack"] },
      ],
      outputs: { out: { from: "finish" } },
    });
    const exp = portion("1 L", source);
    for (const changed of [true, false]) {
      const opts = cleaningOptions(2, 1);
      const { operations } = opts.batchBindings;
      const assignments = [{ batch: 1, ...item(0) }];
      operations.set("pack", { slot: "vessel", from: "stock", assignments });
      operations.set("repack", { slot: "other", from: "more", assignments: [{ batch: 1, ...item(changed ? 1 : 0) }] });
      operations.set("finish", { slot: "vessel", from: "last", assignments });
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([]);
      const washes = scheduleProblem(exp, source, opts).tasks.filter((t) => t.cleaning);
      const before = (path: string) =>
        washes
          .filter((t) => t.successors.some((s) => s.op === path))
          .flatMap((t) => t.needs.flatMap((w) => w.batchItems ?? []));
      // The fixed item's wash gets the same task id either way.
      expect(before("repack")).toEqual(changed ? ["0/1", "0/0"] : ["0/0"]);
      expect(before("finish")).toEqual(changed ? ["0/0", "0/1"] : ["0/0"]);
      expect(tl.tasks.filter((t) => t.kind === "clean")).toHaveLength(changed ? 4 : 2);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, { ...idle, now: -1500 }, opts)).toEqual(tl);
    }
  });

  it.each([
    { residue: undefined, expected: ["0/0"] },
    { residue: "vessel", expected: [] },
    { residue: "second", expected: ["0/0"] },
  ])("washes only the item joining an occupied slot (residue from $residue)", ({ residue, expected }) => {
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, second: { type: box } },
      nodes: [
        ...recipe.nodes.slice(0, 2),
        { ...recipe.nodes[2], uses: ["vessel", "second"], ...(residue && { out: { residue: { vessel: residue } } }) },
        { ...recipe.nodes[0], id: "more", qty: "2 L" },
        {
          ...recipe.nodes[2],
          id: "repack",
          in: residue ? ["more", "pack.residue"] : ["more"],
          after: ["pack"],
          uses: ["second"],
        },
      ],
      outputs: { out: { from: "repack" } },
    });
    const exp = portion("1 L", source);
    const opts = cleaningOptions();
    const { operations } = opts.batchBindings;
    operations.set("pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] });
    opts.items.set("0/1", { type: box, uses: new Map([["pack", {}]]) });
    operations.set("repack", {
      slot: "second",
      from: "more",
      assignments: [
        { batch: 1, ...item(0) },
        { batch: 2, ...item(1) },
      ],
    });
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    const washes = scheduleProblem(exp, source, opts).tasks.filter((t) => t.cleaning);
    expect(washes.flatMap((t) => t.needs.flatMap((w) => w.batchItems ?? []))).toEqual(expected);
    expect(tl.tasks.map((t) => t.node)).toEqual(["pack", ...washes.map((t) => t.node), "repack"]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
  });

  it.each([
    { middle: "second", last: "vessel", unit: 1, expected: [[], ["0/1"]] },
    { middle: "second", last: "vessel", unit: 0, expected: [["0/0"], ["0/0"]] },
    { middle: "second", last: "vessel", unit: 1, hold: "0/0", expected: [[], ["0/1"]] },
    { middle: "second", last: "vessel", unit: 1, hold: "0/1", expected: [[], []] },
    { middle: "vessel", last: "second", unit: 1, expected: [[], ["0/0", "0/1"]] },
    { middle: "vessel", last: "second", unit: 1, residue: "pack", expected: [[], ["0/1"]] },
    { middle: "vessel", last: "second", unit: 1, residue: "repack", expected: [[], ["0/0"]] },
  ])(
    "uses each item's own preceding step for washing, residue and handoffs ($middle, $unit, $residue, $hold)",
    ({ middle, last, unit, residue, hold, expected }) => {
      const source = together({
        ...recipe,
        equipment: { ...recipe.equipment, second: { type: box } },
        nodes: [
          ...recipe.nodes.slice(0, 2),
          { ...recipe.nodes[2], ...(residue === "pack" && { out: { residue: { vessel: "vessel" } } }) },
          { ...recipe.nodes[0], id: "more" },
          {
            ...recipe.nodes[2],
            id: "repack",
            in: ["more"],
            after: ["pack"],
            uses: [middle],
            ...(residue === "repack" && { out: { residue: { vessel: middle } } }),
          },
          { ...recipe.nodes[0], id: "last", qty: "2 L" },
          {
            ...recipe.nodes[2],
            id: "finish",
            in: residue ? ["last", residue + ".residue"] : ["last"],
            after: ["repack"],
            uses: [last],
          },
        ],
        outputs: { out: { from: "finish" } },
      });
      const exp = portion("1 L", source);
      const opts = cleaningOptions();
      const { operations } = opts.batchBindings;
      operations.set("pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] });
      operations.set("repack", { slot: middle, from: "more", assignments: [{ batch: 1, ...item(unit) }] });
      operations.set("finish", {
        slot: last,
        from: "last",
        assignments: [
          { batch: 1, ...item(0) },
          { batch: 2, ...item(1) },
        ],
      });
      if (hold)
        opts.items.set(hold, {
          type: box,
          uses: new Map([[hold === "0/0" ? "pack" : "repack", { holdUntil: "finish" }]]),
        });
      const tl = schedule(exp, source, opts);
      expect(tl.issues).toEqual([]);
      const washes = scheduleProblem(exp, source, opts).tasks.filter((t) => t.cleaning);
      const before = (node: string) =>
        washes
          .filter((t) => t.successors.some((e) => e.op === node))
          .flatMap((t) => t.needs.flatMap((w) => w.batchItems ?? []))
          .sort();
      expect([before("repack"), before("finish")]).toEqual(expected);
      expect(tl.tasks.filter((t) => t.kind === "clean").length).toBe(expected.flat().length);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, { ...idle, now: -1800 }, opts)).toEqual(tl);
      for (const wash of washes) {
        const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== wash.node) };
        const issue = wash.node + ": missing cleaning step";
        expect(validateTimeline(exp, source, edited, opts)).toContain(issue);
        expect(replan(exp, source, edited, idle, opts).issues).toContain(issue);
      }
    },
  );

  it("places a wash between consecutive uses, including an ordinary intermediate slot", () => {
    const registry = buildEquipmentRegistry([
      { id: box, slug: "box", name: "Box", unattended: true, vessel: true, clean: "1 min" },
    ]);
    const source = together({
      ...recipe,
      equipment: { ...recipe.equipment, second: { type: box }, third: { type: box } },
      nodes: [
        ...recipe.nodes,
        { ...recipe.nodes[0], id: "more" },
        { ...recipe.nodes[2], id: "repack", in: ["more"], after: ["pack"], uses: ["second"] },
        { ...recipe.nodes[0], id: "last" },
        { ...recipe.nodes[2], id: "finish", in: ["last"], after: ["repack"], uses: ["third"] },
      ],
      outputs: { out: { from: "finish" } },
    });
    const exp = portion("1 L", source);
    for (const count of [1, 2]) {
      const kitchen = resolveEquipment(
        { format: FORMAT, id: "home", name: "Home", items: [{ type: box, count }] },
        registry,
      );
      const operations = new Map([
        ["pack", { slot: "vessel", from: "stock", assignments: [{ batch: 1, ...item(0) }] }],
        ["finish", { slot: "third", from: "last", assignments: [{ batch: 1, ...item(0) }] }],
      ]);
      const opts = {
        equipment: { registry, kitchen },
        batchBindings: { confirmed: true, registry, kitchen, operations },
        ...(count > 1 && { items: new Map([["0/0", { type: box, uses: new Map([["repack", {}]]) }]]) }),
      };
      const tl = schedule(exp, source, opts);
      const clean = "clean@" + box;
      expect(tl.tasks.map((t) => t.node)).toEqual(["pack", clean, "repack", clean + "#2", "finish"]);
      expect(tl.issues).toEqual([]);
      expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
      expect(replan(exp, source, tl, { ...idle, now: -1200 }, opts)).toEqual(tl);
      const tasks = tl.tasks.map((t) =>
        t.node === "repack"
          ? { ...t, start: -600, end: -300 }
          : t.node === clean + "#2"
            ? { ...t, start: -660, end: -600 }
            : t,
      );
      const issue = clean + "#2 starts before repack ends";
      expect(validateTimeline(exp, source, { ...tl, tasks }, opts)).toContain(issue);
      expect(replan(exp, source, tl, { now: 0, done: tasks, running: [] }, opts).issues).toContain(issue);
    }
  });

  it("replays an extra flexible slot when both its alternatives are also batch assignments", () => {
    const flexible = library({
      slots: { spare: { type: box } },
      op: { uses: ["vessel", "spare"], time: { attention: "passive", duration: "10 min" } },
    });
    const source = together(recipe, { ...flexible.implementations.get("portion"), id: "extra" });
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      { name: "b", expansion: expand(source, "extra", { params: { volume: "2 L" } }) },
    ]).expansion;
    const kitchen = resolveEquipment(
      {
        format: FORMAT,
        id: "both",
        name: "Both",
        items: [
          { type: box, count: 2 },
          { type: tub, count: 2 },
        ],
      },
      registry,
    );
    const opts = options([item(1)], [item(0), item(0, 1)], { registry, kitchen });
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => [t.node, t.start, t.end, t.resources])).toEqual([
      ["b/pack", -600, 0, [box, tub]],
      ["a/pack", -300, 0, [box]],
    ]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
    expect(validateTimeline(exp, source, { ...tl, tasks: tl.tasks.toReversed() }, opts)).toEqual([]);
  });

  it("keeps the spare used by a concurrent ordinary step alongside a batch", () => {
    const ordinary = {
      ...recipe,
      id: "ordinary",
      equipment: { vessel: { type: box, count: "2" } },
      nodes: [
        recipe.nodes[0],
        { ...recipe.nodes[2], in: ["stock"], time: { attention: "passive", duration: "10 min" } },
      ],
    };
    const source = together(recipe, ordinary);
    const exp = combineCooks([
      { name: "a", expansion: portion("1 L", source) },
      { name: "b", expansion: expand(source, "ordinary") },
    ]).expansion;
    const opts = options([item(0)], []);
    opts.batchBindings.operations.delete("b/pack");
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks.map((t) => [t.node, t.start, t.resources])).toEqual([
      ["b/pack", -600, [box, tub]],
      ["a/pack", -300, [box]],
    ]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(replan(exp, source, tl, idle, opts)).toEqual(tl);
  });

  it("preserves opposite spare choices for staggered Cooks after a JSON round trip", () => {
    const flexible = (id: string, duration: string) => ({
      ...library({
        slots: { spare: { type: box } },
        op: { uses: ["vessel", "spare"], time: { attention: "passive", duration } },
      }).implementations.get("portion"),
      id,
    });
    const source = together(recipe, flexible("short", "5 min"), flexible("long", "10 min"));
    const cook = (name: string, id: string, serveAt: number) => ({
      name,
      expansion: expand(source, id, { params: { volume: "2 L" } }),
      serveAt,
    });
    const { expansion, serveBy } = combineCooks([
      cook("a", "short", -150),
      cook("b", "long", 0),
      cook("c", "portion", 0),
    ]);
    const kitchen = resolveEquipment(
      {
        format: FORMAT,
        id: "both",
        name: "Both",
        items: [
          { type: box, count: 3 },
          { type: tub, count: 3 },
        ],
      },
      registry,
    );
    const opts = { ...options([item(0), item(0, 1)], [item(1), item(1, 1)], { registry, kitchen }), serveBy };
    opts.batchBindings.operations.set("c/pack", {
      slot: "vessel",
      from: "c/stock",
      assignments: [
        { batch: 1, ...item(2, 1) },
        { batch: 2, ...item(1, 1) },
      ],
    });
    const tl = schedule(expansion, source, opts);
    expect(tl.issues).toEqual([]);
    // A overlaps C, so A needs the spare box. B overlaps A, so B needs the spare tub.
    expect(tl.tasks.map((t) => [t.node, t.start, t.end])).toEqual([
      ["b/pack", -900, -300],
      ["a/pack", -450, -150],
      ["c/pack", -300, 0],
    ]);
    const saved = JSON.parse(JSON.stringify(tl)) as typeof tl;
    expect(validateTimeline(expansion, source, saved, opts)).toEqual([]);
    expect(replan(expansion, source, saved, idle, opts)).toEqual(tl);
  });

  it("keeps the same made input in two Cooks on independent supplies", () => {
    const prep = { ...recipe, id: "prep", nodes: [recipe.nodes[0]], outputs: { out: { from: "stock" } } };
    const parent = {
      ...recipe,
      nodes: [
        { ...recipe.nodes[0], kind: "use", measured: "after", select: { implementation: "prep" } },
        ...recipe.nodes.slice(1),
      ],
    };
    const source = together(prep, parent);
    const exp = pair("1 L", source);
    const opts = options([item(0)], [item(1)]);
    for (const name of ["a", "b"]) {
      const path = name + "/pack";
      opts.batchBindings.operations.set(path, {
        ...opts.batchBindings.operations.get(path)!,
        from: name + "/stock/stock",
      });
    }
    expect(exp.issues).toEqual([]);
    const tl = schedule(exp, source, opts);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, source, tl, opts)).toEqual([]);
    expect(tl.tasks.map((t) => t.start)).toEqual([-300, -300]);
  });
});

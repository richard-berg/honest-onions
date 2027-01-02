import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  Implementation,
  parseQuantity,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  resolveEquipment,
  referenceLabels,
  roundInstructions,
} from "../src/core/index.ts";
import { focusSteps } from "../src/render/index.ts";
import {
  type Goals,
  type Timeline,
  clock,
  combineCooks,
  compareGoals,
  renderTimeline,
  replan,
  schedule,
  scheduleProblem,
  setting,
  startPrerequisites,
  stationDataOf,
  validateTimeline,
} from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(read(join(fixtures, f))));
const lib = buildLibrary(bundles);
const ref = join(import.meta.dirname, "../../reference-data");
const registry = buildEquipmentRegistry(EquipmentTypes.parse(read(join(ref, "equipment-types.json"))).equipment_types);
const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(read(join(ref, "kitchens/typical-us-apartment.json"))),
  registry,
);
const equipment = { kitchen, registry };
const lexicon = loadLexicon();
const labels = referenceLabels(lexicon, registry);

const H = 3600;
const M = 60;
const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node)!;
const duration = (tl: Timeline, node: string) => {
  const { start, end } = task(tl, node);
  return end - start;
};
const hard = (issues: readonly string[]) =>
  issues.filter((i) => /starts before|over-books|ends after|needs the .* while|isn't heated/.test(i));
const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

describe("scheduling problem export", () => {
  it("keeps the tasting menu's one circulator, distinct temperatures and imputed wait before placement", () => {
    const exp = expand(lib, "menu-chefsteps-tasting");
    const problem = scheduleProblem(exp, lib, { equipment });
    const json = JSON.stringify(problem);
    expect(JSON.stringify(scheduleProblem(exp, lib, { equipment }))).toBe(json);
    expect(parseStrictJson(json)).toEqual(problem);
    expect(problem.mode).toBe("jit");
    expect(problem.windows).toEqual([]);
    expect(problem.resources.find((r) => r.lane === equipmentId("refrigerator"))?.capacity).toBe("unlimited");
    const bath = equipmentId("sous-vide-circulator");
    expect(problem.resources.find((r) => r.lane === bath)).toMatchObject({ items: [4], preheat: { typ: 20 * M } });
    const states = problem.tasks.flatMap((t) => t.heat.filter((h) => h.lane === bath).map((h) => h.state));
    expect(new Set(states)).toEqual(new Set(["135 [degF]", "90 Cel", "75 Cel", "95 [degF]"]));
    expect(problem.tasks.find((t) => t.node === "beef/cook")).toMatchObject({
      duration: 24 * H,
      load: 0,
      successors: [{ op: "beef/pat_dry", max: 2 * H, imputed: true, allowedWait: 2 * H, freshnessMax: 2 * H }],
    });
    expect(problem.issues).toContain("canape/gel/juicer: the kitchen has no juicer");
  });

  it.each([
    { pots: 1, stockpots: 1, fits: true },
    { pots: 2, stockpots: 2, fits: true },
    { pots: 2, stockpots: 1, fits: false },
  ])(
    "exports and checks $pots pot(s) alongside two narrower slots with $stockpots stockpot(s)",
    ({ pots, stockpots, fits }) => {
      const kitchen = resolveEquipment(
        EquipmentSnapshot.parse({
          format: "recipe-graph/2.0",
          id: "pots",
          name: "Pots",
          items: ["dutch-oven", "stockpot", "saucepan"].map((type) => ({
            type: equipmentId(type),
            count: type === "stockpot" ? stockpots : 1,
          })),
        }),
        registry,
      );
      const opts = { equipment: { kitchen, registry } };
      const choice = { choice: [{ type: equipmentId("dutch-oven") }, { type: equipmentId("saucepan") }] };
      const impl = Implementation.parse({
        id: "boil-water",
        produces: [{ port: "out", product: productId("water") }],
        params: {},
        equipment: { first: { type: equipmentId("pot"), count: String(pots) }, second: choice, third: choice },
        nodes: [
          {
            id: "boil",
            kind: "op",
            technique: techniqueId("boil"),
            text: "Boil.",
            uses: ["first", "second", "third"],
            time: { attention: "active", duration: "10 min" },
            storage: [{ max: "0 s" }],
          },
          {
            id: "serve",
            kind: "op",
            technique: techniqueId("plate"),
            text: "Serve.",
            in: ["boil"],
            time: { attention: "active", duration: "1 min" },
          },
        ],
        outputs: { out: { from: "serve" } },
      });
      const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
      const exp = expand(lib, impl.id);
      // Both narrower slots need the Dutch oven and saucepan between them.
      // The first slot can move entirely onto stockpots only if there are enough.
      const problem = scheduleProblem(exp, lib, opts);
      if (fits) {
        const timeline = schedule(exp, lib, opts);
        expect(timeline.issues).toEqual([]);
        expect(validateTimeline(exp, lib, timeline, opts)).toEqual([]);
        expect(task(timeline, "boil").resources).toEqual(
          expect.arrayContaining(["dutch-oven", "stockpot", "saucepan"].map(equipmentId)),
        );
        expect(problem.issues).toEqual([]);
      } else {
        expect(problem.issues).toContain("boil: grouping found no placement, forced waits unavailable");
      }
      expect(problem.forcedWaitsAvailable).toBe(fits);
      expect(problem.tasks.find((t) => t.node === "boil")).toMatchObject({
        duration: 10 * M,
        needs: [
          { slot: "first", lanes: [equipmentId("dutch-oven"), equipmentId("stockpot")], units: pots },
          { slot: "second", lanes: [equipmentId("dutch-oven"), equipmentId("saucepan")], units: 1 },
          { slot: "third", lanes: [equipmentId("dutch-oven"), equipmentId("saucepan")], units: 1 },
        ],
        successors: [{ op: "serve", max: 0, allowedWait: fits ? 0 : "unavailable" }],
      });
      expect(problem.tasks.find((t) => t.node === "serve")?.deadline?.at).toBe(0);
    },
  );

  it("frees a Dutch oven by moving the pot to the stockpot and the stockpot user to a skillet", () => {
    const types = ["dutch-oven", "stockpot", "skillet", "saucepan"];
    const kitchen = resolveEquipment(
      EquipmentSnapshot.parse({
        format: "recipe-graph/2.0",
        id: "vessels",
        name: "Vessels",
        items: types.map((type) => ({ type: equipmentId(type) })),
      }),
      registry,
    );
    const either = (...types: string[]) => ({ choice: types.map((type) => ({ type: equipmentId(type) })) });
    const equipment = {
      water: { type: equipmentId("pot") },
      onions: either("stockpot", "skillet"),
      broth: either("dutch-oven", "saucepan"),
      sauce: either("dutch-oven", "saucepan"),
    };
    const impl = Implementation.parse({
      id: "prepare",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment,
      nodes: [
        {
          id: "prep",
          kind: "op",
          technique: techniqueId("mix"),
          text: "Prepare.",
          uses: Object.keys(equipment),
          time: { attention: "active", duration: "10 min" },
        },
      ],
      outputs: { out: { from: "prep" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const exp = expand(lib, impl.id);
    const opts = { equipment: { kitchen, registry } };
    const timeline = schedule(exp, lib, opts);
    expect(timeline.issues).toEqual([]);
    expect(validateTimeline(exp, lib, timeline, opts)).toEqual([]);
    expect(task(timeline, "prep").resources).toEqual(expect.arrayContaining(types.map(equipmentId)));
  });

  it("preserves control edges, load and merged availability windows", () => {
    const problem = scheduleProblem(expand(lib, "jollof-chicken-thighs"), lib, {
      equipment,
      available: [
        [-H, 0],
        [-2 * H, -H],
        [-5 * H, -4 * H],
      ],
    });
    expect(problem.windows).toEqual([
      [-5 * H, -4 * H],
      [-2 * H, 0],
    ]);
    expect(problem.tasks.find((t) => t.node === "salt_chicken")).toMatchObject({
      load: 100,
      control: [{ kind: "start-when", op: "bake_rice", offset: 0 }],
    });
    expect(problem.tasks.find((t) => t.node === "roast_chicken")?.control).toEqual([
      { kind: "finish-together", op: "bake_rice", offset: 0 },
    ]);
  });

  it("distinguishes the pasta's zero storage limit from the wait forced by the other steps", () => {
    const problem = scheduleProblem(expand(lib, "spaghetti-carbonara-bacon"), lib, { equipment });
    const drain = problem.tasks.find((t) => t.node === "drain")!;
    expect(drain.successors.find((e) => e.op === "combine")).toMatchObject({ max: 0, allowedWait: 45 });
  });
});

describe("schedule v0 (#25): golden cases from whipped-cream.json", () => {
  const exp = expand(lib, "chocolate-pots-de-creme");
  const tl = schedule(exp, lib, { equipment });

  it("pots de crème: the chill starts by about T - 4h35m, and whipping finishes within 15 min of T, overlapping the temper", () => {
    const chill = task(tl, "chill");
    expect(chill.start).toBeGreaterThanOrEqual(-(4 * H + 45 * M));
    expect(chill.start).toBeLessThanOrEqual(-(4 * H + 25 * M));
    expect(chill.range).toEqual({ min: 4 * H });
    const whip = task(tl, "cream/high");
    expect(whip.end).toBeGreaterThanOrEqual(-15 * M);
    expect(task(tl, "cream/medium/low").start).toBeLessThan(task(tl, "temper").end);
    expect(task(tl, "serve").end).toBe(0);
  });

  it("rhubarb fool: assembled at T - 6h is valid within the assembled fool's 6 h fridge hold; earlier isn't", () => {
    const fool = expand(lib, "rhubarb-fool");
    const jit = schedule(fool, lib, { equipment });
    expect(task(jit, "assemble").end).toBe(0);
    const shift = (by: number, stored?: string): Timeline => ({
      ...jit,
      tasks: jit.tasks.map((t) => ({
        ...t,
        start: t.start - by,
        end: t.end - by,
        ...(t.node === "assemble" && stored ? { stored } : {}),
      })),
    });
    expect(validateTimeline(fool, lib, shift(6 * H), { equipment })).toEqual([
      "assemble: waiting requires a listed storage condition",
    ]);
    expect(validateTimeline(fool, lib, shift(6 * H, "fridge"), { equipment })).toEqual([]);
    expect(validateTimeline(fool, lib, shift(6 * H + M, "fridge"), { equipment })).toEqual([
      "assemble: ready 6 h 1 min before serving, but keeps 6 h",
    ]);
  });
});

describe("refrigerated waits before the next step (#22)", () => {
  it.each([
    ["waffles-whole-wheat-blender", "finish", "leaven", "fridge, in a bowl", 48],
    ["chocolate-pots-de-creme", "chill", "temper", "fridge", 72],
    ["apple-pie-pecan-bourbon-caramel", "dough/chill", "roll", "fridge, wrapped", 48],
    ["pie-shell-blind-baked", "chill", "line", "fridge, wrapped", 24],
    ["lemon-chiffon-pie", "set", "serve", "fridge", 48],
    ["french-onion-soup", "season", "fill", "fridge", 48],
  ] as const)("%s allows %s to wait for %s up to the fridge limit", (id, from, to, stored, hours) => {
    const exp = expand(lib, id);
    const tl = schedule(exp, lib, { lexicon });
    expect(tl.issues).toEqual([]);
    // Move the producer and its prerequisites together, leaving unrelated prep on the day of service.
    const prerequisites = startPrerequisites(exp, lib, tl, { lexicon });
    const early = new Set<string>([from]);
    for (const node of early) for (const before of prerequisites.get(node)!) early.add(before);
    const check = (wait: number) => {
      const shift = wait - (task(tl, to).start - task(tl, from).end);
      const tasks = tl.tasks.map((t) =>
        early.has(t.node)
          ? { ...t, start: t.start - shift, end: t.end - shift, ...(t.node === from ? { stored } : {}) }
          : t,
      );
      return validateTimeline(exp, lib, { ...tl, tasks }, { lexicon });
    };
    expect(check(hours * H)).toEqual([]);
    expect(check(hours * H + M)).toEqual([`${from}: waits ${hours} h 1 min for ${to}, but keeps ${hours} h`]);
  });
});

describe("pie timings (pie-dough.json, #22)", () => {
  it("bakes the shell while the apples cook and boils the caramel while they cool", () => {
    const exp = expand(lib, "apple-pie-pecan-bourbon-caramel");
    const tl = schedule(exp, lib, { equipment });
    expect(validateTimeline(exp, lib, tl, { equipment })).toEqual([]);
    expect(overlap(task(tl, "bake_edge"), task(tl, "cook_apples"))).toBe(true);
    expect(overlap(task(tl, "boil"), task(tl, "cool_apples"))).toBe(true);
  });

  it("chills the easy dough, cools the filling before assembly and cools the gooey pie for at least four hours", () => {
    const tl = schedule(expand(lib, "apple-pie-gooey"), lib, { equipment, lexicon });
    expect(duration(tl, "dough/chill")).toBeGreaterThanOrEqual(2 * H);
    for (const roll of ["roll_bottom", "roll_top"])
      expect(task(tl, roll).start).toBeGreaterThanOrEqual(task(tl, "dough/chill").end);
    expect(duration(tl, "cool_filling")).toBe(H);
    expect(task(tl, "fill").start).toBeGreaterThanOrEqual(task(tl, "cool_filling").end);
    expect(duration(tl, "cool")).toBeGreaterThanOrEqual(4 * H);
  });

  it("sweetens the optional whipped cream just before serving the lemon chiffon pie", () => {
    const tl = schedule(expand(lib, "lemon-chiffon-pie", { choose: { topping: "include" } }), lib, { equipment });
    expect(task(tl, "sweeten_cream").end).toBe(task(tl, "serve").start);
    expect(task(tl, "serve").end).toBe(0);
  });
});

it("keeps the guava soda demand unresolved before charging (#132, plated.json)", () => {
  const exp = expand(lib, "guava-alinea");
  const snapshot = {
    registry,
    kitchen: resolveEquipment(
      EquipmentSnapshot.parse({
        format: "recipe-graph/2.0",
        id: "home",
        name: "Home",
        items: [{ type: equipmentId("siphon"), attributes: { volume: "1 L" } }],
      }),
      registry,
    ),
  };
  const opts = {
    equipment: snapshot,
    batchBindings: {
      ...snapshot,
      confirmed: true,
      operations: new Map([
        [
          "soda/charge",
          {
            from: "soda/chill",
            slot: "siphon",
            assignments: [{ batch: 1, row: 0, unit: 0 }],
          },
        ],
      ]),
    },
  };
  const issue =
    "soda/charge: need a single scaled input draw for batch demand within the selected supply at soda/chill";
  const ordinary = schedule(exp, lib, { equipment: snapshot });
  const tl = schedule(exp, lib, opts);
  expect(tl.tasks).toEqual(ordinary.tasks);
  expect(tl.issues).toContain(issue);
  expect(validateTimeline(exp, lib, tl, opts)).toContain(issue);
  expect(scheduleProblem(exp, lib, opts).tasks.find((t) => t.node === "soda/charge")?.needs).toEqual([
    { slot: "soda/siphon", lanes: [equipmentId("siphon")], units: 1 },
  ]);
});

describe("three layers from one batch of batter (#22, baking.json)", () => {
  const exp = expand(lib, "devils-food-cake-bravetart");
  const pan = equipmentId("round-cake-pan");
  const withPans = (count: number) => ({
    lexicon,
    equipment: {
      registry,
      kitchen: {
        ...kitchen,
        items: [
          ...kitchen.items.filter((item) => item.type !== pan),
          { type: pan, count, holds: 1, unattended: true, attributes: { diameter: "8 [in_i]" } },
          { type: equipmentId("cake-turntable"), count: 1, holds: 1, unattended: true, attributes: {} },
        ],
      },
    },
  });
  const untimed = "5 step(s) have no duration and take no time: melt, mix, portion, frost, temper";
  const cake = lib.implementations.get(exp.root)!;
  const variant = (changes: object) => {
    const impl = Implementation.parse({ ...cake, ...changes });
    const copy = { ...lib, implementations: new Map(lib.implementations).set(impl.id, impl) };
    const expanded = expand(copy, impl.id);
    expect(expanded.issues).toEqual([]);
    return schedule(expanded, copy, withPans(2));
  };

  it("reuses a pan at the 90-minute limit, then frosts all three cooled layers together", () => {
    const opts = withPans(2);
    const tl = schedule(exp, lib, opts);
    expect(tl.issues).toEqual([untimed]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    const start = task(tl, "portion").end;
    expect(
      tl.tasks.filter((t) => t.resources.includes(pan)).map((t) => [t.node, t.start - start, t.end - start]),
    ).toEqual([
      ["bake", 0, 30 * M],
      ["cool", 30 * M, 90 * M],
      ["bake#2", 90 * M, 120 * M],
      ["cool#2", 120 * M, 180 * M],
    ]);
    expect(task(tl, "frost").start).toBe(start + 180 * M);
    expect(tl.tasks.filter((t) => t.kind !== "step")).toMatchObject([
      { node: `preheat@${equipmentId("oven")}`, kind: "preheat", target: equipmentId("oven") },
    ]);
    const prereqs = startPrerequisites(exp, lib, tl, opts);
    expect(prereqs.get("bake#2")).toEqual(expect.arrayContaining(["portion", "cool"]));
    expect(prereqs.get("frost")).toEqual(["cool", "cool#2"]);
    const problem = scheduleProblem(exp, lib, opts);
    const units = (node: string) =>
      problem.tasks.find((t) => t.node === node)?.needs.find((n) => n.slot === "cake_pans")?.units;
    expect(["portion", "bake", "cool", "bake#2", "cool#2"].map(units)).toEqual([undefined, 2, 2, 1, 1]);
    expect(problem.tasks.find((t) => t.node === "portion")?.successors).toMatchObject([
      { op: "bake", max: 90 * M, allowedWait: 90 * M },
      { op: "bake#2", max: 90 * M, allowedWait: 90 * M },
    ]);
    expect(problem.tasks.find((t) => t.node === "cool")?.successors).toContainEqual(
      expect.objectContaining({ op: "bake#2", orderOnly: true }),
    );
    const overlap = { ...tl, tasks: tl.tasks.map((t) => (t.node === "bake#2" ? { ...t, start: t.start - M } : t)) };
    expect(validateTimeline(exp, lib, overlap, opts)).toEqual(
      expect.arrayContaining(["bake#2 starts before cool ends", "bake#2: over-books the cook or equipment"]),
    );
    const edited = { ...tl, tasks: tl.tasks.filter((t) => t.node !== "cool#2") };
    expect(validateTimeline(exp, lib, edited, opts)).toContain("cool#2: missing task");
  });

  it("shows the oven start and flags untimed cake steps without extending the hands-on span", () => {
    const tl = schedule(exp, lib, withPans(2));
    // 15 min of preheating, two 90 min bake/cool rounds, then 30 min of chilling.
    expect(tl.goals.S).toBe(0);
    const text = renderTimeline(tl, exp, 19 * M, labels);
    expect(text).toContain("serve by 19:00; no timed hands-on work");
    expect(text).toContain("First scheduled step at 15:15, 3 h 45 min before");
    expect(text).toContain("Allow time for steps shown as 0 s.");
    expect(text).not.toContain("start by 19:00");
    expect(text).toContain(untimed);
  });

  it("identifies the portions for each round in the timeline and in focus mode", () => {
    const tl = schedule(exp, lib, withPans(2));
    const text = renderTimeline(tl, exp, 18 * 60, labels);
    expect(text).toContain("bake (bake)  Round 1, 2 of 3 portions");
    expect(text).toContain("bake#2 (bake)  Round 2, 1 of 3 portions");
    const steps = focusSteps(tl, exp, lib, labels);
    expect(steps.find((s) => s.node === "bake#2")?.text).toMatch(/^Round 2, 1 of 3 portions\. Put one portion/);
    expect(steps.find((s) => s.node === "cool#2")?.text).toMatch(/^Round 2, 1 of 3 portions\. Cool/);
  });

  it("keeps the rounds and dependencies of two combined Cooks separate", () => {
    const { expansion, serveBy } = combineCooks([
      { name: "lunch", expansion: exp, serveAt: -6 * H },
      { name: "dinner", expansion: exp },
    ]);
    const opts = { ...withPans(2), serveBy };
    const tl = schedule(expansion, lib, opts);
    expect(validateTimeline(expansion, lib, tl, opts)).toEqual([]);
    const instructions = roundInstructions(expansion, tl.tasks);
    const prerequisites = startPrerequisites(expansion, lib, tl, opts);
    for (const cook of ["lunch", "dinner"]) {
      expect(instructions.get(`${cook}/bake#2`)).toMatchObject({
        source: { path: `${cook}/bake` },
        label: "Round 2, 1 of 3 portions",
      });
      expect(prerequisites.get(`${cook}/frost`)).toEqual([`${cook}/cool`, `${cook}/cool#2`]);
    }
  });

  it("reports the batter limit when the first layers leave their pans a minute late", () => {
    const opts = withPans(2);
    const tl = schedule(exp, lib, opts);
    const cool = task(tl, "cool");
    const late = replan(
      exp,
      lib,
      tl,
      {
        now: cool.end + M,
        done: tl.tasks.filter((t) => t.end <= cool.start),
        running: [cool],
      },
      opts,
    );
    expect(task(late, "bake#2").start).toBe(cool.end + M);
    const wait = "portion: waits 1 h 31 min for bake#2, but keeps 1 h 30 min";
    expect(late.issues).toContain(wait);
    expect(validateTimeline(exp, lib, late, opts)).toContain(wait);
  });

  it("reports a shortage with one pan even if its holds override allows concurrent operations", () => {
    for (const holds of [1, 3]) {
      const opts = withPans(1);
      const items = opts.equipment.kitchen.items.map((i) => (i.type === pan ? { ...i, holds } : i));
      const bound = { ...opts, equipment: { registry, kitchen: { ...kitchen, items } } };
      const short = schedule(exp, lib, bound);
      const shortage = "cake_pans: needs 2 round-cake-pan, the kitchen has 1";
      expect(short.issues).toContain(shortage);
      expect(short.tasks.some((t) => t.node === "bake#2")).toBe(false);
      expect(roundInstructions(exp, short.tasks).size).toBe(0);
      expect(validateTimeline(exp, lib, short, bound)).toContain(shortage);
      expect(replan(exp, lib, short, { now: -6 * H, done: [], running: [] }, bound).issues).toContain(shortage);
    }
  });

  it("does not apply aggregate batch assignments to a recipe already split into timed rounds", () => {
    // Supply a measured total so the aggregate batch planner can check every assignment.
    const measured = Implementation.parse({
      ...cake,
      nodes: cake.nodes.map((node) =>
        node.id === "portion" ? { ...node, out: { batter: { qty: "3 {portion}" } } } : node,
      ),
    });
    const copy = { ...lib, implementations: new Map(lib.implementations).set(measured.id, measured) };
    const expanded = expand(copy, measured.id);
    expect(expanded.issues).toEqual([]);
    const original = withPans(2);
    const row = original.equipment.kitchen.items.findIndex((i) => i.type === pan);
    const assignments = [0, 1, 0].map((unit, i) => ({
      batch: i + 1,
      row,
      unit,
      usableCapacity: parseQuantity("1 {portion}"),
    }));
    const opts = {
      ...original,
      batchBindings: {
        ...original.equipment,
        confirmed: true,
        operations: new Map([["bake", { slot: "cake_pans", from: "portion", assignments }]]),
      },
    };
    const tl = schedule(expanded, copy, opts);
    const issue = "bake: cannot reserve an aggregate batch assignment across separate recipe rounds";
    expect(tl.issues).toContain(issue);
    expect(validateTimeline(expanded, copy, tl, opts)).toEqual([issue]);
    expect(tl.tasks).toEqual(schedule(expanded, copy, original).tasks);
    expect(duration(tl, "bake#2")).toBe(30 * M);
  });

  it("keeps the original single round with three pans", () => {
    const opts = withPans(3);
    const full = schedule(exp, lib, opts);
    expect(full.issues).toEqual([untimed]);
    expect(roundInstructions(exp, full.tasks).size).toBe(0);
    expect(full.tasks.filter((t) => t.resources.includes(pan)).map((t) => t.node)).toEqual(["bake", "cool"]);
    expect(task(full, "frost").start - task(full, "portion").end).toBe(90 * M);
    expect(validateTimeline(exp, lib, full, opts)).toEqual([]);
  });

  it("ignores a preheat with the same event ID as a second round", () => {
    const full = schedule(exp, lib, withPans(3));
    const tasks = full.tasks.map((t) => (t.kind === "preheat" ? { ...t, node: "bake#2" } : t));
    expect(roundInstructions(exp, tasks).size).toBe(0);
    expect(renderTimeline({ ...full, tasks }, exp, 18 * 60, labels)).not.toContain("Round 1");
    expect(focusSteps({ tasks }, exp, lib, labels).some((s) => s.text.startsWith("Round "))).toBe(false);
  });

  it("keeps a missing second bake separate from the preheat that occupies its ID", () => {
    const opts = withPans(2);
    const plan = schedule(exp, lib, opts);
    const tasks = plan.tasks
      .filter((t) => t.node !== "bake#2")
      .map((t) => (t.kind === "preheat" ? { ...t, node: "bake#2" } : t));
    const edited = { ...plan, tasks };
    const missing = "bake#2#2: missing task";
    expect.soft(validateTimeline(exp, lib, edited, opts)).toEqual([missing]);
    const required = startPrerequisites(exp, lib, edited, opts);
    expect.soft(required.get("bake#2")).toEqual([]);
    expect.soft(required.get("cool#2")).toEqual(["bake#2#2"]);
    expect(required.has("bake#2#2")).toBe(false);
    const next = replan(exp, lib, edited, { now: 0, done: [], running: [] }, opts);
    expect(next.issues).toEqual([...plan.issues, missing]);
    expect(next.tasks).toEqual(tasks);
  });

  it("reports a storage limit even a minute too short for a second round", () => {
    const plan = variant({
      nodes: cake.nodes.map((n) => (n.id === "portion" ? { ...n, storage: [{ max: "89 min" }] } : n)),
    });
    expect(plan.issues).toContain("portion: waits 1 h 30 min for bake#2, but keeps 1 h 29 min");
  });

  it.each([
    ["portion", { storage: [{ max: "0 s" }] }],
    ["portion", { storage: [{ condition: "fridge", max: "90 min" }] }],
    ["bake", { role: "cook" }],
    ["frost", { in: [{ from: "cool", qty: "100/3 %" }, "frosting"] }],
  ] as const)("keeps the full demand for an unsupported %s step (%j)", (id, changes) => {
    const plan = variant({ nodes: cake.nodes.map((n) => (n.id === id ? { ...n, ...changes } : n)) });
    expect(plan.issues).toContain("cake_pans: needs 3 round-cake-pan, the kitchen has 2");
    expect(plan.tasks.some((t) => t.node === "bake#2")).toBe(false);
  });

  it.each([
    undefined,
    { first: "bake", last: "cool" },
    { first: "bake", last: "cool", counts: ["2", "2"] },
    { first: "bake", last: "cool", counts: ["3/2", "3/2"] },
    { first: "bake", last: "frost", counts: ["2", "1"] },
  ])("retains the original demand without a usable two-round declaration (%j)", (two_rounds) => {
    const slots = cake.equipment!;
    const plan = variant({ equipment: { ...slots, cake_pans: { ...slots.cake_pans, two_rounds } } });
    expect(plan.issues).toContain("cake_pans: needs 3 round-cake-pan, the kitchen has 2");
    expect(plan.tasks.some((t) => t.node === "bake#2")).toBe(false);
  });

  it("leaves an uncounted slot at one vessel with no implied rounds", () => {
    const slots = cake.equipment!;
    const { count: _count, ...single } = slots.cake_pans!;
    const plan = variant({ equipment: { ...slots, cake_pans: single } });
    expect(plan.issues).toEqual([untimed]);
    expect(plan.tasks.some((t) => t.node === "bake#2")).toBe(false);
  });
});

describe("schedule v0 (#25): constraints", () => {
  it("schedules every fixture in both modes without breaking order, the cook, or the equipment, deterministically", () => {
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const exp = expand(lib, impl.id);
      for (const mode of ["jit", "relaxed"] as const) {
        const tl = schedule(exp, lib, { equipment, mode });
        expect(hard(tl.issues), `${impl.id} ${mode}`).toEqual([]);
        expect(tl.tasks.every((t) => t.end <= 0 && Number.isInteger(t.start) && Number.isInteger(t.end))).toBe(true);
        const cook = tl.tasks.filter((t) => t.load === 100 && t.end > t.start);
        for (const a of cook)
          for (const b of cook)
            if (a !== b) expect(a.end <= b.start || b.end <= a.start, `${impl.id}: ${a.node} / ${b.node}`).toBe(true);
        expect(schedule(exp, lib, { equipment, mode })).toEqual(tl);
      }
    }
  });

  it("keeps a no-wait chain back to back (carbonara: drain, reserve the water, temper the sauce, toss)", () => {
    const tl = schedule(expand(lib, "spaghetti-carbonara-bacon"), lib, { equipment });
    expect(task(tl, "reserve_water").start).toBe(task(tl, "drain").end);
    expect(task(tl, "temper_sauce").start).toBe(task(tl, "reserve_water").end);
    expect(task(tl, "combine").start).toBe(task(tl, "temper_sauce").end);
    // The steps between drain and toss are forced waits for the pasta, not violations.
    expect(tl.issues.filter((i) => /waits/.test(i))).toEqual([]);
  });

  it("heats the water while rendering bacon and whisks the base with the strained fat before draining", () => {
    const tl = schedule(expand(lib, "spaghetti-carbonara-bacon"), lib, { equipment });
    const heat = task(tl, "heat_water");
    const base = task(tl, "whisk_base");
    expect(overlap(heat, task(tl, "render_bacon"))).toBe(true);
    expect(task(tl, "cook_pasta").start).toBe(heat.end);
    expect(base.start).toBeGreaterThanOrEqual(task(tl, "strain_bacon").end);
    expect(overlap(base, task(tl, "cook_pasta"))).toBe(true);
    expect(base.end).toBeLessThanOrEqual(task(tl, "drain").start);
  });

  it("shares the oven's two racks and reports equipment the kitchen lacks or has too few of", () => {
    const op = (id: string, extra: object) => ({ id, kind: "op", technique: techniqueId("bake"), text: id, ...extra });
    const bake = (id: string) =>
      op(id, { uses: ["oven", "sheet"], time: { attention: "passive", duration: "30 min" } });
    const impl = Implementation.parse({
      id: "three-trays",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {
        oven: { type: equipmentId("oven") },
        sheet: { type: equipmentId("rimmed-baking-sheet") },
        grill: { type: equipmentId("charcoal-grill") },
        plates: { type: equipmentId("plate"), count: "10" },
      },
      nodes: [
        bake("a"),
        bake("b"),
        bake("c"),
        op("serve", {
          in: ["a", "b", "c"],
          uses: ["grill", "plates"],
          time: { attention: "active", duration: "1 min" },
        }),
      ],
      outputs: { out: { from: "serve" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
    const tl = schedule(expand(l, "three-trays"), l, { equipment });
    const bakes = ["a", "b", "c"].map((id) => task(tl, id));
    const overlapping = bakes.filter((x) => bakes.some((y) => y !== x && x.start < y.end && y.start < x.end));
    expect(overlapping).toHaveLength(2);
    expect(Math.min(...bakes.map((b) => b.start))).toBe(-(M + 60 * M));
    expect(tl.issues).toEqual([
      "grill: the kitchen has no charcoal-grill",
      "plates: needs 10 plate, the kitchen has 8",
    ]);
  });

  it("reports when the recipe doesn't fit the cook's window", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    expect(schedule(exp, lib, { equipment, available: [[-5 * H, 0]] }).issues).toContain(
      "doesn't fit the window: the first hands-on step starts 6 h 1 min before serving; the window opens 5 h before",
    );
    expect(
      schedule(exp, lib, { equipment, available: [[-7 * H, 0]] }).issues.some((i) => i.startsWith("doesn't fit")),
    ).toBe(false);
  });
});

describe("schedule v0 (#25): durations", () => {
  it("uses the middle of a range, the minimum of an open one, the cook's state, and amounts per unit", () => {
    const pots = schedule(expand(lib, "chocolate-pots-de-creme"), lib, { equipment });
    expect(task(pots, "custard").end - task(pots, "custard").start).toBe(10 * M);
    expect(task(pots, "custard").range).toEqual({ min: 8 * M, max: 12 * M });
    expect(task(pots, "chill").end - task(pots, "chill").start).toBe(4 * H);
    // Irish coffee whips 1 fl oz by hand: "pourable" is 1-2 min per cup, so 90 s × 1/8.
    const coffee = schedule(expand(lib, "irish-coffee"), lib, { equipment });
    expect(task(coffee, "cream/whisk").end - task(coffee, "cream/whisk").start).toBe(11);
  });
});

describe("schedule v0 (#25): modes and goals", () => {
  it("rounds a half-second up after adding the overload from every window", () => {
    const impl = Implementation.parse({
      id: "stir-water",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      nodes: [
        {
          id: "stir",
          kind: "op",
          technique: techniqueId("stir"),
          text: "Stir.",
          time: {
            duration: "1275 s",
            attention: { class: "intermittent", poll_cost: "86 s", poll_every: "100 s" },
          },
          storage: [{ max: "0 s" }],
        },
      ],
      outputs: { out: { from: "stir" } },
    });
    const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
    const tl = schedule(expand(lib, impl.id), lib, { mode: "relaxed", lexicon, serveBy: { out: -6 } });
    expect(tl.issues).toEqual([]);
    expect(task(tl, "stir")).toMatchObject({ start: -1281, end: -6, load: 86 });
    // The two windows over 70% contain 981 and 1194 seconds of work.
    // (981 × 86 − 84000) + (1194 × 86 − 84000) = 19050 percent-seconds.
    expect(tl.goals.O).toBe(191);
  });

  it("relaxed keeps every 20 minutes under 70% of the cook where it can", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    const jit = schedule(exp, lib, { equipment });
    const relaxed = schedule(exp, lib, { equipment, mode: "relaxed" });
    expect(jit.goals.O).toBeGreaterThan(0);
    expect(relaxed.goals.O).toBe(0);
    expect(relaxed.goals.S).toBeGreaterThanOrEqual(jit.goals.S);
  });

  it("compares goals in the mode's order, within the tolerance (10 min or 5%; 5% for freshness)", () => {
    const g = (F: number, S: number, O: number): Goals => ({ F, S, O });
    expect(compareGoals("jit", g(1, 9000, 0), g(1.04, 3600, 0))).toBeGreaterThan(0);
    expect(compareGoals("jit", g(1, 3600, 0), g(2, 600, 0))).toBeLessThan(0);
    expect(compareGoals("jit", g(0, 3600, 0), g(0, 4100, 0))).toBe(0);
    expect(compareGoals("relaxed", g(5, 3600, 0), g(0, 3600, 900))).toBeLessThan(0);
    expect(compareGoals("relaxed", g(5, 3600, 0), g(0, 3600, 500))).toBeGreaterThan(0);
  });
});

describe("schedule v0 (#25): text", () => {
  it("gives no start time when every step lacks a duration", () => {
    const exp = expand(lib, "jollof-spice-mix");
    const text = renderTimeline(schedule(exp, lib, { equipment }), exp, 19 * M, labels);
    expect(text).toContain("serve by 19:00; no timed hands-on work");
    expect(text).toContain("Allow time for steps shown as 0 s.");
    expect(text).not.toContain("start by");
    expect(text).not.toContain("First scheduled step");
  });

  it("prints clock times, lanes, goals, and issues", () => {
    const exp = expand(lib, "chocolate-pots-de-creme");
    const text = renderTimeline(schedule(exp, lib, { equipment }), exp, 19 * 60, labels);
    expect(text).toContain("schedule (just in time): serve by 19:00; start by 12:59, 6 h 1 min before");
    expect(text).toContain("  14:33–18:33           4 h           chill (chill)  [ramekin, refrigerator]");
    expect(text).toContain("  refrigerator: 14:33–18:33 chill");
    expect(text).toContain("! ramekins: needs 8 ramekin, the kitchen has 6");
    expect(clock(-20 * H, 8 * 60)).toBe("12:00 (1 day before)");
  });
});

describe("schedule (#26): oven temperature, preheats, and racks", () => {
  const op = (id: string, extra: object) => ({ id, kind: "op", technique: techniqueId("bake"), text: id, ...extra });
  const bake = (id: string, temp: string, minutes: number) =>
    op(id, {
      in: ["prep"],
      uses: ["oven", `sheet_${id}`],
      settings: { oven: temp },
      time: { attention: "passive", duration: `${minutes} min` },
    });
  /** Two bakes after one 10-minute prep, with no preheat step: the scheduler adds them. */
  const twoBakes = (a: string, b: string) => {
    const impl = Implementation.parse({
      id: "two-bakes",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {
        oven: { type: equipmentId("oven") },
        sheet_a: { type: equipmentId("rimmed-baking-sheet") },
        sheet_b: { type: equipmentId("rimmed-baking-sheet") },
      },
      nodes: [
        op("prep", { technique: techniqueId("mix"), time: { attention: "active", duration: "10 min" } }),
        bake("a", a, 30),
        bake("b", b, 20),
        op("serve", {
          technique: techniqueId("serve"),
          in: ["a", "b"],
          time: { attention: "active", duration: "1 min" },
        }),
      ],
      outputs: { out: { from: "serve" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
    return { l, exp: expand(l, "two-bakes") };
  };
  const twoOvens = resolveEquipment(
    EquipmentSnapshot.parse({
      format: "recipe-graph/2.0",
      id: "two-ovens",
      name: "Two ovens",
      items: [
        { type: equipmentId("oven"), count: 2 },
        { type: equipmentId("rimmed-baking-sheet"), count: 2 },
      ],
    }),
    registry,
  );

  it("inserts a preheat with the oven's default time, marked inferred, overlapping the cook's prep", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const tl = schedule(exp, l, { equipment });
    const pre = tl.tasks.filter((t) => t.kind !== "step");
    expect(pre.map((t) => t.node)).toEqual([`preheat@${equipmentId("oven")}`]);
    expect(pre[0]).toMatchObject({
      load: 0,
      resources: [equipmentId("oven")],
      settings: { [equipmentId("oven")]: "350 [degF]" },
      range: { min: 15 * M, max: 15 * M },
    });
    expect(pre[0]!.end - pre[0]!.start).toBe(15 * M);
    expect(pre[0]!.end).toBe(Math.min(task(tl, "a").start, task(tl, "b").start));
    expect(overlap(pre[0]!, task(tl, "prep"))).toBe(true);
    expect(tl.issues).toEqual([]);
  });

  it("distinguishes an earlier oven preheat from the first timed hands-on work", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const tl = schedule(exp, l, { equipment });
    // The 15-minute preheat starts five minutes before the 10-minute prep.
    expect(tl.goals.S).toBe(41 * M);
    const text = renderTimeline(tl, exp, 19 * M, labels);
    expect(text).toContain("start by 18:19, 41 min before (first timed hands-on work)");
    expect(text).toContain("First scheduled step at 18:14, 46 min before");
    expect(text).not.toContain("Allow time");
  });

  it("racks: two sheets at one temperature share the oven", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const tl = schedule(exp, l, { equipment });
    expect(overlap(task(tl, "a"), task(tl, "b"))).toBe(true);
    expect(task(tl, "a").settings).toEqual({ [equipmentId("oven")]: "350 [degF]" });
  });

  it("two temperatures never share an oven, and the change between them takes a preheat", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const tl = schedule(exp, l, { equipment });
    const [a, b] = [task(tl, "a"), task(tl, "b")];
    expect(overlap(a, b)).toBe(false);
    const [early, late] = a.start < b.start ? [a, b] : [b, a];
    const pre = tl.tasks.filter((t) => t.kind !== "step");
    expect(pre.map((t) => [t.node, t.settings])).toEqual([
      [`preheat@${equipmentId("oven")}`, { [equipmentId("oven")]: early.settings![equipmentId("oven")] }],
      [`preheat@${equipmentId("oven")}#2`, { [equipmentId("oven")]: late.settings![equipmentId("oven")] }],
    ]);
    expect(pre[1]!.start).toBeGreaterThanOrEqual(early.end);
    expect(pre[1]!.end).toBe(late.start);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, l, tl, { equipment })).toEqual([]);
  });

  it("validates hand-edited timelines: two temperatures at once, and a run with no preheat", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const tl = schedule(exp, l, { equipment });
    const [a, b] = [task(tl, "a"), task(tl, "b")];
    const [early, late] = a.start < b.start ? [a, b] : [b, a];
    // Slide the later bake back over the earlier one, its preheat with it.
    const by = late.start - early.start;
    const slid: Timeline = {
      ...tl,
      tasks: tl.tasks.map((t) =>
        t.node === late.node || t.node === `preheat@${equipmentId("oven")}#2`
          ? { ...t, start: t.start - by, end: t.end - by }
          : t,
      ),
    };
    expect(validateTimeline(exp, l, slid, { equipment })).toContain(
      `${late.node}: needs the ${equipmentId("oven")} at ${setting(late.settings![equipmentId("oven")]!)} while ${early.node} needs ${setting(early.settings![equipmentId("oven")]!)}`,
    );
    const unheated: Timeline = { ...tl, tasks: tl.tasks.filter((t) => t.node !== `preheat@${equipmentId("oven")}#2`) };
    expect(validateTimeline(exp, l, unheated, { equipment })).toEqual([
      `${late.node}: the ${equipmentId("oven")} isn't heated to ${setting(late.settings![equipmentId("oven")]!)} first`,
    ]);
  });

  it("does not heat the oven when a preheat targets another item but retains the oven setting", () => {
    const exp = expand(lib, "beets-roasted-whole");
    const opts = { equipment, lexicon, stations: stationDataOf(read(join(ref, "stations.json"))) };
    const plan = schedule(exp, lib, opts);
    const heat = plan.tasks.find((t) => t.kind === "preheat")!;
    expect(startPrerequisites(exp, lib, plan, opts).get("roast")).toEqual([heat.node]);
    const tasks = plan.tasks.map((t) => (t === heat ? { ...t, target: equipmentId("whisk") } : t));
    const edited = { ...plan, tasks };
    const missing = `roast: the ${equipmentId("oven")} isn't heated to 325 °F first`;
    expect.soft(validateTimeline(exp, lib, edited, opts)).toEqual([missing]);
    expect.soft(startPrerequisites(exp, lib, edited, opts).get("roast")).not.toContain(heat.node);
    const next = replan(exp, lib, edited, { now: heat.start, done: [], running: [] }, opts);
    expect.soft(next.issues).toEqual([missing]);
    expect(next.tasks).toEqual(tasks);
    const focus = focusSteps(edited, exp, lib, labels).find((step) => step.node === heat.node);
    expect.soft(focus?.settings).toEqual({});
    const text = renderTimeline(edited, exp, 18 * 60, labels);
    expect(text).not.toMatch(/\(preheat; inferred\).*325 °F/);
  });

  it("a kitchen with two ovens runs both temperatures at once, one per oven", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const opts = { equipment: { kitchen: twoOvens, registry } };
    const tl = schedule(exp, l, opts);
    expect(overlap(task(tl, "a"), task(tl, "b"))).toBe(true);
    expect(
      new Set(
        [...task(tl, "a").resources, ...task(tl, "b").resources].filter((r) => r.startsWith(equipmentId("oven"))),
      ),
    ).toEqual(new Set([`${equipmentId("oven")} 1`, `${equipmentId("oven")} 2`]));
    expect(
      tl.tasks
        .filter((t) => t.kind !== "step")
        .map((t) => t.node)
        .sort(),
    ).toEqual([`preheat@${equipmentId("oven")} 1`, `preheat@${equipmentId("oven")} 2`]);
    expect(validateTimeline(exp, l, tl, opts)).toEqual([]);
  });

  it("a preheat sets only the named oven even if it carries settings for both", () => {
    const { l, exp } = twoBakes("350 [degF]", "450 [degF]");
    const opts = { equipment: { kitchen: twoOvens, registry } };
    const plan = schedule(exp, l, opts);
    const [first, second] = plan.tasks.filter((t) => t.kind === "preheat");
    const tasks = plan.tasks
      .filter((t) => t !== second)
      .map((t) => (t === first ? { ...t, settings: { ...first.settings, ...second!.settings } } : t));
    const edited = { ...plan, tasks };
    const b = task(plan, "b");
    const oven = Object.keys(b.settings!)[0]!;
    expect(validateTimeline(exp, l, edited, opts)).toEqual([`b: the ${oven} isn't heated to 450 °F first`]);
    const required = startPrerequisites(exp, l, edited, opts);
    expect(required.get("a")).toContain(first!.node);
    expect(required.get("b")).not.toContain(first!.node);
  });

  it("buttermilk soup: roasts at 375 °F, then the oven drops to 350 °F for the pepitas while the soup simmers and blends", () => {
    const tl = schedule(expand(lib, "soup-roasted-broccoli-buttermilk"), lib, { equipment });
    expect(task(tl, "roast").settings).toEqual({ [equipmentId("oven")]: "375 [degF]" });
    expect(task(tl, "toast").settings).toEqual({ [equipmentId("oven")]: "350 [degF]" });
    expect(task(tl, "lower_oven").start).toBeGreaterThanOrEqual(task(tl, "roast").end);
    expect(task(tl, "toast").start).toBeGreaterThanOrEqual(task(tl, "lower_oven").end);
    expect(overlap(task(tl, "toast"), task(tl, "simmer")) || overlap(task(tl, "toast"), task(tl, "puree"))).toBe(true);
    // The recipe's own preheat and lowering do the work: nothing inferred.
    expect(tl.tasks.some((t) => t.kind === "preheat")).toBe(false);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("French onion soup: the croutons toast while the soup simmers, then the oven switches to broil", () => {
    const tl = schedule(expand(lib, "french-onion-soup"), lib, { equipment });
    expect(task(tl, "toast").settings).toEqual({ [equipmentId("oven")]: "400 [degF]" });
    expect(overlap(task(tl, "toast"), task(tl, "simmer"))).toBe(true);
    expect(task(tl, "broiler").start).toBeGreaterThanOrEqual(task(tl, "toast").end);
    expect(task(tl, "broil")).toMatchObject({ settings: { [equipmentId("oven")]: "broil" } });
    expect(task(tl, "broil").start).toBeGreaterThanOrEqual(task(tl, "broiler").end);
    expect(tl.tasks.some((t) => t.kind === "preheat")).toBe(false);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("butternut risotto: two sheets (45 and 30 min) at 400 °F share one oven", () => {
    const tl = schedule(expand(lib, "risotto-butternut-pressure-cooker"), lib, { equipment });
    const [chunks, dice] = [task(tl, "roast_chunks"), task(tl, "roast_dice")];
    expect([chunks.end - chunks.start, dice.end - dice.start]).toEqual([45 * M, 30 * M]);
    expect(overlap(chunks, dice)).toBe(true);
    expect(chunks.start).toBeGreaterThanOrEqual(task(tl, "preheat").end);
    // The preheat runs while the cook cuts the squash.
    expect(overlap(task(tl, "preheat"), task(tl, "cut"))).toBe(true);
    expect(overlap(task(tl, "brown_butter"), task(tl, "pressure"))).toBe(true);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("a step on the oven with no setting takes the recipe's preheat temperature, after the preheat (cornbread's brown butter)", () => {
    const tl = schedule(expand(lib, "cornbread-brown-butter"), lib, { equipment });
    expect(task(tl, "brown").settings).toEqual({ [equipmentId("oven")]: "425 [degF]" });
    expect(task(tl, "brown").start).toBeGreaterThanOrEqual(task(tl, "preheat").end);
    expect(tl.tasks.some((t) => t.kind === "preheat")).toBe(false);
  });

  it("a recipe's preheat with no time takes the oven's (jollof)", () => {
    const tl = schedule(expand(lib, "jollof-chicken-thighs"), lib, { equipment });
    expect(task(tl, "preheat").end - task(tl, "preheat").start).toBe(15 * M);
    expect(tl.issues.join("\n")).not.toMatch(/no duration[^\n]*\bpreheat\b/);
    expect(task(tl, "toast_rice").start).toBeGreaterThanOrEqual(task(tl, "simmer_sauce").end);
    expect(overlap(task(tl, "simmer_sauce"), task(tl, "preheat"))).toBe(true);
  });

  it("jollof: with time estimates, the rice rinses during the simmer and shares the oven with the chicken", () => {
    // The authored rinse and roast have no duration. Give this test copy positive times to exercise overlap.
    const jollof = lib.implementations.get("jollof-chicken-thighs")!;
    const estimates = new Map([
      ["rinse_rice", "2 min"],
      ["roast_chicken", "10 min"],
    ]);
    const timed = Implementation.parse({
      ...jollof,
      nodes: jollof.nodes.map((n) =>
        n.kind === "op" && estimates.has(n.id) ? { ...n, time: { ...n.time, duration: estimates.get(n.id) } } : n,
      ),
    });
    const copy = { ...lib, implementations: new Map(lib.implementations).set(timed.id, timed) };
    const exp = expand(copy, timed.id);
    const tl = schedule(exp, copy, { equipment, lexicon });
    expect(validateTimeline(exp, copy, tl, { equipment, lexicon })).toEqual([]);
    expect(overlap(task(tl, "rinse_rice"), task(tl, "simmer_sauce"))).toBe(true);
    const rice = task(tl, "bake_rice");
    const chicken = task(tl, "roast_chicken");
    expect(rice.settings).toEqual({ [equipmentId("oven")]: "350 [degF]" });
    expect(chicken.settings).toEqual(rice.settings);
    expect(overlap(chicken, rice)).toBe(true);
    expect(chicken.end).toBe(rice.end);
  });

  it("a menu's courses take turns in one oven at their own temperatures", () => {
    const tl = schedule(expand(lib, "menu-fall-dinner"), lib, { equipment });
    const oven = tl.tasks.filter((t) => t.settings?.[equipmentId("oven")]);
    expect(new Set(oven.map((t) => t.settings![equipmentId("oven")]))).toEqual(
      new Set(["350 [degF]", "375 [degF]", "400 [degF]"]),
    );
    for (const x of oven) for (const y of oven) if (x !== y && overlap(x, y)) expect(x.settings).toEqual(y.settings);
    expect(hard(tl.issues)).toEqual([]);
  });

  it("prints each oven step's setting and marks inferred preheats", () => {
    const { l, exp } = twoBakes("350 [degF]", "350 [degF]");
    const text = renderTimeline(schedule(exp, l, { equipment }), exp, 19 * 60, labels);
    expect(text).toMatch(/15 min {11}preheat@oven \(preheat; inferred\) {2}\[oven @ 350 °F\]/);
    expect(text).toMatch(
      /a \(bake\) {2}\[oven @ 350 °F, rimmed-baking-sheet\]|a \(bake\) {2}\[rimmed-baking-sheet, oven @ 350 °F\]/,
    );
  });
});

describe("pressure cooking (stock.json, #22)", () => {
  it("uses one cooker for the corn risotto and blends the purée during the four minutes under pressure", () => {
    const cooker = equipmentId("pressure-cooker");
    const items = [...kitchen.items, { type: cooker, count: 1, holds: 1, unattended: false, attributes: {} }];
    const opts = { equipment: { registry, kitchen: { ...kitchen, items } }, lexicon };
    const exp = expand(lib, "risotto-corn-pressure-cooker");
    const tl = schedule(exp, lib, opts);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    expect(tl.tasks.filter((t) => t.resources.includes(cooker)).map((t) => t.node)).toEqual([
      "saute_corn",
      "aromatics",
      "toast",
      "deglaze",
      "load",
      "pressure",
      "release",
      "remove",
      "finish",
    ]);
    expect(duration(tl, "pressure")).toBe(4 * M);
    expect(task(tl, "puree").start).toBeGreaterThanOrEqual(task(tl, "pressure").start);
    expect(task(tl, "puree").end).toBeLessThanOrEqual(task(tl, "pressure").end);
  });

  it("makes the beef stock before reducing it into demi-glace", () => {
    const tl = schedule(expand(lib, "demi-glace-beef"), lib, { equipment, lexicon });
    expect(duration(tl, "stock/pressure")).toBe(2 * H);
    expect(task(tl, "stock/strain").end).toBeLessThanOrEqual(task(tl, "reduce").start);
    expect(duration(tl, "reduce")).toBe(90 * M);
    expect(task(tl, "season").end).toBe(0);
  });
});

describe("schedule: sous vide baths in the ChefSteps fixtures (#10)", () => {
  const BATH = equipmentId("sous-vide-circulator");
  const onBath = (tl: Timeline) => tl.tasks.filter((t) => t.resources.includes(BATH)).sort((a, b) => a.start - b.start);

  it("poutine: one circulator runs the fries at 90 °C, then reheats to 75 °C for the cheese sauce, each run after its own preheat", () => {
    const tl = schedule(expand(lib, "poutine-modern"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(onBath(tl).map((t) => [t.node, t.settings?.[BATH]])).toEqual([
      [`preheat@${equipmentId("sous-vide-circulator")}`, "90 Cel"],
      ["fries/cook", "90 Cel"],
      [`preheat@${equipmentId("sous-vide-circulator")}#2`, "75 Cel"],
      ["sauce/cook", "75 Cel"],
    ]);
    expect(task(tl, `preheat@${equipmentId("sous-vide-circulator")}#2`)).toMatchObject({
      kind: "preheat",
      target: equipmentId("sous-vide-circulator"),
      range: { min: 20 * M, max: 20 * M },
    });
    expect(duration(tl, "fries/cook")).toBe(15 * M);
    expect(duration(tl, "sauce/cook")).toBe(15 * M);
    expect(task(tl, "plate_up").end).toBe(0);
    expect(tl.issues.filter((i) => /the kitchen has no/.test(i))).toEqual([
      "fries/sealer: the kitchen has no vacuum-sealer",
      "sauce/sealer: the kitchen has no vacuum-sealer",
      "demi/stock/cooker: the kitchen has no pressure-cooker",
    ]);
  });

  it("bourguignon: the 24-hour bath starts the day before, after a preheat at 135 °F", () => {
    const tl = schedule(expand(lib, "boeuf-bourguignon-chefsteps"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    const cook = task(tl, "cook");
    expect(cook.end - cook.start).toBe(24 * H);
    expect(cook.start).toBeLessThan(-24 * H);
    const ash = task(tl, "ash/dehydrate");
    expect(duration(tl, ash.node)).toBe(10 * H);
    expect(ash.resources).toContain(equipmentId("oven"));
    expect(ash.start).toBeGreaterThanOrEqual(-19 * H);
    expect(ash.start).toBeLessThan(-7 * H);
    expect(onBath(tl).map((t) => [t.node, t.settings?.[BATH]])).toEqual([
      [`preheat@${equipmentId("sous-vide-circulator")}`, "135 [degF]"],
      ["cook", "135 [degF]"],
    ]);
  });

  it("the tasting menu: five bath uses at four temperatures take turns on one circulator; the beef can't hold it until dinner", () => {
    const tl = schedule(expand(lib, "menu-chefsteps-tasting"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    const runs = onBath(tl);
    expect(runs.filter((t) => t.kind === "step")).toHaveLength(5);
    expect(Math.abs(tl.goals.S - (28 * H + 30 * M))).toBeLessThan(10 * M);
    expect(new Set(runs.map((t) => t.settings?.[BATH]))).toEqual(
      new Set(["135 [degF]", "90 Cel", "75 Cel", "95 [degF]"]),
    );
    for (const a of runs)
      for (const b of runs)
        if (a !== b && a.settings?.[BATH] !== b.settings?.[BATH])
          expect(overlap(a, b), `${a.node} / ${b.node}`).toBe(false);
    expect(task(tl, "beef/cook").start).toBeLessThan(-24 * H);
    expect(clock(task(tl, "beef/cook").end, 19 * M)).toBe("14:45");
    expect(task(tl, "duck/melt").end).toBeGreaterThanOrEqual(-2 * H);
    expect(task(tl, "poutine/sauce/blend").end).toBeGreaterThanOrEqual(-2 * H);
    // The fries' bath (their late steps are placed first) takes the circulator on the day, so the beef ends early
    // and waits past the 2 h imputed for it: reported, not hidden. A search-based placer could find better (#10).
    expect(tl.issues.filter((i) => /but keeps/.test(i) && !/keeps 0 s/.test(i))).toEqual([
      "beef/cook: waits 4 h for beef/pat_dry, but keeps 2 h (imputed: no storage limit is written; set one on the recipe)",
    ]);
    expect(task(tl, "beef/cook").imputedKeep).toBe(2 * H);
    // The sample kitchen's gaps are reported, not hidden (operator, 2026-11-01).
    expect(tl.issues.filter((i) => /the kitchen has no/.test(i))).toEqual([
      "canape/gel/juicer: the kitchen has no juicer",
      "canape/squeeze_bottle: the kitchen has no squeeze-bottle",
      "duck/duck/sealer: the kitchen has no vacuum-sealer",
      "duck/pickled/mandoline: the kitchen has no mandoline",
      "duck/sealer: the kitchen has no vacuum-sealer",
      "duck/duck/processor: the kitchen has no food-processor",
      "beef/ash/grinder: the kitchen has no spice-grinder",
      "batch:demi-glace-beef/stock/cooker: the kitchen has no pressure-cooker",
      "poutine/fries/sealer: the kitchen has no vacuum-sealer",
      "poutine/sauce/sealer: the kitchen has no vacuum-sealer",
    ]);
    // One serve-by time for the whole menu (#32): the two plates that can't wait are made early, and say so.
    expect(tl.issues.filter((i) => /keeps 0 s/.test(i)).map((i) => i.split(":")[0])).toEqual([
      "canape/assemble",
      "poutine/plate_up",
    ]);
  });

  it("two steps at the same temperature share a bath run when nothing else needs the circulator", () => {
    const pair: Implementation = {
      id: "beef-and-duck",
      produces: [
        { port: "beef", product: productId("boeuf-bourguignon") },
        { port: "duck", product: productId("duck-breast-cooked") },
      ],
      params: { guests: { kind: "scale", default: "4 {guest}" } },
      nodes: [
        {
          id: "beef",
          kind: "use",
          product: productId("boeuf-bourguignon"),
          qty: "1 {serving} per {guest}",
          measured: "after",
          select: { implementation: "boeuf-bourguignon-chefsteps" },
        },
        {
          id: "duck",
          kind: "use",
          product: productId("duck-breast-cooked"),
          qty: "1 {serving} per {guest}",
          measured: "after",
          select: { implementation: "duck-breast-sous-vide-crumble" },
        },
      ],
      outputs: { beef: { from: "beef" }, duck: { from: "duck" } },
    };
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [pair] }]);
    const tl = schedule(expand(l, "beef-and-duck"), l, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    const [beef, duck] = [task(tl, "beef/cook"), task(tl, "duck/cook")];
    // The duck goes in while the beef's bath runs, and the bath stays at 135 °F after the beef comes out: one run, one preheat.
    expect(overlap(beef, duck)).toBe(true);
    expect(duck.end - duck.start).toBe(H);
    expect(
      onBath(tl)
        .filter((t) => t.kind !== "step")
        .map((t) => t.settings?.[BATH]),
    ).toEqual(["135 [degF]"]);
    expect(tl.issues.filter((i) => /but keeps/.test(i))).toEqual([]);
  });
});

describe("schedule: imputed storage limits where none is written (#10)", () => {
  const poutine = expand(lib, "poutine-modern");
  const tl = schedule(poutine, lib, { equipment });
  const shift = (paths: readonly string[], by: number): Timeline => ({
    ...tl,
    tasks: tl.tasks.map((t) => (paths.includes(t.node) ? { ...t, start: t.start - by, end: t.end - by } : t)),
  });

  it("as made, a step's output keeps 2 hours (USDA's Danger Zone rule), enforced and labelled imputed", () => {
    const sauce = ["sauce/slice", "sauce/bag", "sauce/cook"];
    expect(validateTimeline(poutine, lib, shift(sauce, H), { equipment }).filter((i) => /keeps 2 h/.test(i))).toEqual(
      [],
    );
    expect(validateTimeline(poutine, lib, shift(sauce, 3 * H), { equipment })).toContain(
      "sauce/cook: waits 3 h for sauce/blend, but keeps 2 h (imputed: no storage limit is written; set one on the recipe)",
    );
  });

  it("a written condition with no max keeps by condition: fridge 3 days, freezer 3 months; written limits are kept as written", () => {
    const duck = expand(lib, "duck-beet-chocolate-chefsteps");
    const dtl = schedule(duck, lib, { equipment });
    const pickle = ["pickled/peel", "pickled/slice", "pickled/brine", "pickled/pickle"];
    const early = (by: number): Timeline => ({
      ...dtl,
      tasks: dtl.tasks.map((t) => (pickle.includes(t.node) ? { ...t, start: t.start - by, end: t.end - by } : t)),
    });
    expect(
      validateTimeline(duck, lib, early(2 * 86400), { equipment }).filter((i) => /pickled\/pickle: waits/.test(i)),
    ).toEqual([]);
    expect(
      validateTimeline(duck, lib, early(4 * 86400), { equipment }).find((i) => /pickled\/pickle: waits/.test(i)),
    ).toMatch(/but keeps 72 h \(imputed/);
    const fries = [
      "fries/peel",
      "fries/cut",
      "fries/brine",
      "fries/bag",
      "fries/cook",
      "fries/dry",
      "fries/heat_oil",
      "fries/blanch_fry",
      "fries/freeze",
    ];
    expect(
      validateTimeline(poutine, lib, shift(fries, 30 * 86400), { equipment }).filter((i) =>
        /fries\/freeze: waits/.test(i),
      ),
    ).toEqual([]);
    // The cheese sauce's "warm water bath" names no max and isn't the fridge or freezer: 2 h.
    expect(
      validateTimeline(poutine, lib, shift(["sauce/slice", "sauce/bag", "sauce/cook", "sauce/blend"], 3 * H), {
        equipment,
      }).find((i) => /sauce\/blend: waits/.test(i)),
    ).toMatch(/keeps 2 h \(imputed/);
  });

  it("the text timeline marks an imputed limit only where the wait uses at least half of it", () => {
    const menu = expand(lib, "menu-chefsteps-tasting");
    const text = renderTimeline(schedule(menu, lib, { equipment }), menu, 19 * 60, labels);
    expect(text).toMatch(/beef\/cook \(cook\).*\(keeps ≤ 2 h, imputed\)/);
    expect(text).not.toMatch(/poutine\/sauce\/cook \(cook\).*imputed/);
  });
});

describe("schedule: plated dishes (plated.json, #126)", () => {
  const D = 86400;
  const keeps = (tl: Timeline) => tl.issues.filter((i) => /but keeps/.test(i) && !/keeps 0 s/.test(i));
  const stations = stationDataOf(read(join(ref, "stations.json")));

  it("jelly of quail: the 24-36 h thaw filtration runs overnight two days out, and the parfait sets a full day before serving", () => {
    const tl = schedule(expand(lib, "jelly-of-quail-fat-duck"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(keeps(tl)).toEqual([]);
    expect(Math.abs(tl.goals.S - 67 * H)).toBeLessThan(H);
    expect(tl.issues).toContain("mousse/pacojet: the kitchen has no pacojet");
    const filter = task(tl, "jelly/filter");
    expect(task(tl, "jelly/freeze").end).toBeLessThanOrEqual(filter.start);
    expect(filter.range).toEqual({ min: 24 * H, max: 36 * H });
    expect(filter.end - filter.start).toBe(30 * H);
    // After the filtration: reduce, chill, and a 12 h herb infusion before the jelly is set.
    expect(filter.end).toBeLessThanOrEqual(task(tl, "jelly/infuse").start);
    expect(task(tl, "jelly/infuse").end - task(tl, "jelly/infuse").start).toBe(12 * H);
    expect(task(tl, "jelly/bouillon/strain").end).toBeLessThanOrEqual(task(tl, "jelly/pressure").start);
    expect(task(tl, "jelly/bouillon/blanch").start).toBeLessThan(-2 * D);
    // The parfait marinates 24 h, then sets at least 24 h in the fridge.
    expect(task(tl, "parfait/marinate").end - task(tl, "parfait/marinate").start).toBe(24 * H);
    expect(task(tl, "parfait/set").start).toBeLessThanOrEqual(-24 * H);
    expect(duration(tl, "parfait/set")).toBeGreaterThanOrEqual(24 * H);
    expect(duration(tl, "tuile/cook")).toBe(7 * H);
    expect(task(tl, "tuile/cook").end).toBeLessThanOrEqual(task(tl, "tuile/dry").start);
    expect(duration(tl, "tuile/dry")).toBe(24 * H);
    expect(task(tl, "mousse/spin").start).toBeGreaterThanOrEqual(-19 * H);
    expect(task(tl, "set_mousse").end).toBeLessThanOrEqual(task(tl, "jelly_layer").start);
    expect(task(tl, "set_jelly").end).toBeLessThanOrEqual(task(tl, "cream_layer").start);
    expect(task(tl, "serve").end).toBe(0);
  });

  it("gazpacho: the ice cream base matures overnight (8-24 h) before it is churned", () => {
    const tl = schedule(expand(lib, "red-cabbage-gazpacho-mustard-ice-cream-fat-duck"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(keeps(tl)).toEqual([]);
    const mature = task(tl, "ice_cream/mature");
    expect(mature.range).toEqual({ min: 8 * H, max: 24 * H });
    expect(mature.end - mature.start).toBe(16 * H);
    expect(mature.end).toBeLessThanOrEqual(task(tl, "ice_cream/churn").start);
    expect(Math.abs(tl.goals.S - 17 * H)).toBeLessThan(H);
    expect(duration(tl, "gazpacho/soak")).toBe(2 * H);
    expect(task(tl, "gazpacho/fresh_juice").end).toBe(task(tl, "gazpacho/finish").start);
    expect(task(tl, "gazpacho/finish").end).toBe(task(tl, "plate").start);
    expect(task(tl, "pour").end).toBe(0);
  });

  it("venison: two 8-hour veal stock extractions; the first waits in the fridge through the second", () => {
    const tl = schedule(expand(lib, "venison-granola-alinea"), lib, { equipment });
    expect(hard(tl.issues)).toEqual([]);
    expect(Math.abs(tl.goals.S - 22 * H)).toBeLessThan(H);
    expect(task(tl, "sauce/stock/first").start).toBeLessThan(-19 * H);
    expect(task(tl, "sauce/stock/first").end - task(tl, "sauce/stock/first").start).toBe(8 * H);
    expect(task(tl, "sauce/stock/first_strain").stored).toBe("fridge");
    expect(duration(tl, "sauce/stock/second")).toBe(8 * H);
    expect(task(tl, "sauce/stock/second").start).toBeGreaterThanOrEqual(task(tl, "sauce/stock/first_strain").end);
    // The source says only "reserve"; the operator put it in the fridge (2026-11-01), so the 8-hour wait is within its imputed 3 days.
    expect(keeps(tl)).toEqual([]);
  });

  it("guava: freezes the two plaque layers and basil ice overnight, then refreezes the joined plaque", () => {
    const exp = expand(lib, "guava-alinea");
    const opts = {
      equipment,
      stations: { ...stations, stations: [...stations.stations, { id: "dining", equipment: [] }] },
      service: { places: new Map([["table", "dining"]]) },
    };
    const tl = schedule(exp, lib, opts);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    expect(Math.abs(tl.goals.S - 18 * H)).toBeLessThan(H);
    for (const node of ["plaque/freeze_avo", "plaque/freeze_brie", "ice/freeze"]) {
      expect(duration(tl, node)).toBe(12 * H);
      expect(task(tl, node).resources).toContain(equipmentId("freezer"));
    }
    const joined = task(tl, "plaque/join");
    expect(task(tl, "plaque/freeze_avo").end).toBeLessThanOrEqual(joined.start);
    expect(task(tl, "plaque/freeze_brie").end).toBeLessThanOrEqual(joined.start);
    expect(task(tl, "plaque/refreeze").start).toBe(joined.end);
    expect(duration(tl, "plaque/refreeze")).toBe(2 * H);
    expect(task(tl, "pour").end).toBe(0);
  });

  it("s'mores: dries the chocolate while making the marshmallows and freezes them before plating", () => {
    const exp = expand(lib, "smores-wd50");
    const tl = schedule(exp, lib, { equipment });
    expect(validateTimeline(exp, lib, tl, { equipment })).toEqual([]);
    expect(Math.abs(tl.goals.S - (5 * H + 30 * M))).toBeLessThan(10 * M);
    expect(duration(tl, "crispy/dry")).toBe(5 * H);
    expect(overlap(task(tl, "crispy/dry"), task(tl, "marshmallows/churn"))).toBe(true);
    expect(task(tl, "marshmallows/molds").start).toBe(task(tl, "marshmallows/churn").start);
    expect(duration(tl, "marshmallows/freeze")).toBeGreaterThanOrEqual(H);
    expect(task(tl, "marshmallows/freeze").end).toBeLessThanOrEqual(task(tl, "top").start);
    expect(task(tl, "top").end).toBe(0);
  });

  it("polenta: allows 1 h 50 min with equipment alone and 2 h 14 min with the CLI settings", () => {
    const exp = expand(lib, "polenta-pressure-cooked-mcah");
    const basic = schedule(exp, lib, { equipment });
    const full = schedule(exp, lib, { equipment, lexicon, stations });
    expect(basic.goals.S).toBe(H + 50 * M);
    expect(full.goals.S).toBe(2 * H + 14 * M);
    expect(task(full, "marinara/trim_hulled").start).toBe(-full.goals.S);
    expect(renderTimeline(full, exp, 19 * M, labels)).toContain("serve by 19:00; start by 16:46, 2 h 14 min before");
    for (const tl of [basic, full]) {
      expect(duration(tl, "pressure")).toBe(12 * M);
      expect(task(tl, "plate").end).toBe(0);
    }
  });
});

describe("schedule: the tortillas pipeline (#440)", () => {
  const exp = expand(lib, "tortillas-buttermilk-bacon-fat");
  // Without the technique lexicon an intermittent step costs the cook nothing.
  const opts = { equipment, lexicon };
  const tl = schedule(exp, lib, opts);

  it("rolls the next tortilla while one cooks", () => {
    const roll = task(tl, "roll");
    const cook = task(tl, "cook");
    // 2-3 min of rolling and 2 min in the pan per tortilla, two 15 s checks of it: one
    // leaves every 181 s (3 min, plus the second that keeps the rounded loads within one cook).
    expect(cook.start - roll.start).toBe(2.5 * M);
    expect(roll.end - roll.start).toBe(7 * 181 + 2.5 * M);
    expect(cook.end - cook.start).toBe(7 * 181 + 2 * M);
    expect([roll.load, cook.load]).toEqual([83, 17]);
    expect(cook.end).toBe(0);
    expect(tl.issues).toEqual([]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
  });
});

// Target: packages/engines/test/intermittent-polling.test.ts
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  Implementation,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type Task, type Timeline, replan, schedule } from "../src/schedule/index.ts";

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

/** An op that waits for nothing: technique, duration, and attention. */
const step = (id: string, technique: string, duration: string, attention: unknown, inputs: string[] = []) => ({
  id,
  kind: "op",
  technique: techniqueId(technique),
  text: id,
  ...(inputs.length ? { in: inputs } : {}),
  time: { attention, duration },
});

/** Schedules the steps, joined by a final instant "serve" step. */
function run(steps: { id: string }[], opts: Parameters<typeof schedule>[2] = { lexicon }) {
  const nodes = [
    ...steps,
    step(
      "serve",
      "serve",
      "0 s",
      "passive",
      steps.map((s) => s.id),
    ),
  ];
  const impl = Implementation.parse({
    id: "polling-case",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    nodes,
    outputs: { out: { from: "serve" } },
  });
  const library = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
  const exp = expand(library, impl.id);
  return { exp, library, tl: schedule(exp, library, opts) };
}

const task = (tl: Timeline, node: string) => tl.tasks.find((t) => t.node === node) as Task;
const overlap = (a: Task, b: Task) => a.start < b.end && b.start < a.end;

describe("intermittent load (#31)", () => {
  it("takes the time per check over the check interval, from the Technique's defaults", () => {
    // sear: every 2 min, 20 s each; saute: every 1 min, 15 s each.
    const { tl } = run([step("a", "sear", "10 min", "intermittent"), step("b", "saute", "10 min", "intermittent")]);
    expect(task(tl, "a").load).toBe(17);
    expect(task(tl, "b").load).toBe(25);
    expect(task(tl, "a").resources).toContain("cook");
    expect(tl.issues).toEqual([]);
  });

  it("lets the step override the interval, the count, and the time per check", () => {
    const { tl } = run([
      step("every", "sear", "10 min", { class: "intermittent", poll_every: "5 min" }),
      step("count", "sear", "10 min", { class: "intermittent", polls: "2" }),
      step("cost", "sear", "10 min", { class: "intermittent", poll_cost: "30 s" }),
    ]);
    expect(task(tl, "every").load).toBe(7); // 20 s every 5 min
    expect(task(tl, "count").load).toBe(7); // 2 checks of 20 s in 10 min
    expect(task(tl, "cost").load).toBe(25); // 30 s every 2 min
  });

  it("spreads a bare count of two checks across ten minutes", () => {
    const { tl } = run([step("pan", "sear", "10 min", { class: "intermittent", polls: "2", poll_cost: "20 s" })]);
    expect(tl.issues).toEqual([]);
    expect(task(tl, "pan")).toMatchObject({ load: 7, polls: [-400, -200] });
  });

  it.each(["2 min", "2 {apple}", "1 + 2 s"])("reports polls %s and reserves the cook without checks", (polls) => {
    const { tl } = run([step("pan", "sear", "10 min", { class: "intermittent", polls, poll_cost: "20 s" })]);
    expect(tl.issues).toEqual([`pan: polls ${polls} is not a count; taking all of the cook`]);
    expect(task(tl, "pan").load).toBe(100);
    expect(task(tl, "pan").polls).toBeUndefined();
  });

  it("reports conflicting overrides and a cost without a duration before calculating checks", () => {
    const attention = { class: "intermittent", polls: "2", poll_every: "1 min", poll_cost: "3" };
    const { tl } = run([step("pan", "sear", "10 min", attention)]);
    expect(tl.issues).toEqual([
      "pan: polls and poll_every are exclusive; taking all of the cook",
      "pan: poll_cost 3 is not a duration; taking all of the cook",
    ]);
    expect(task(tl, "pan").load).toBe(100);
    expect(task(tl, "pan").polls).toBeUndefined();
  });

  it("fits five pans at once beside each other, but not six", () => {
    const pans = (n: number) => Array.from({ length: n }, (_, i) => step(`pan${i}`, "sear", "10 min", "intermittent"));
    const together = (tl: Timeline, n: number) => {
      const ts = Array.from({ length: n }, (_, i) => task(tl, `pan${i}`));
      return ts.every((a) => ts.every((b) => overlap(a, b)));
    };
    expect(together(run(pans(5)).tl, 5)).toBe(true);
    expect(together(run(pans(6)).tl, 6)).toBe(false);
  });

  it("takes the whole cook, with an issue, for a Technique without polling defaults", () => {
    const { tl } = run([step("odd", "x", "10 min", "intermittent")]);
    expect(task(tl, "odd").load).toBe(100);
    expect(tl.issues).toEqual([`odd: no polling defaults for ${techniqueId("x")}; taking all of the cook`]);
  });

  it("needs no Technique defaults when the step says both the interval and the time per check", () => {
    const { tl } = run([step("odd", "x", "10 min", { class: "intermittent", poll_every: "1 min", poll_cost: "6 s" })]);
    expect(task(tl, "odd").load).toBe(10);
    expect(tl.issues).toEqual([]);
  });

  it("records the lexicon's content id on the timeline", () => {
    expect(run([step("a", "sear", "10 min", "intermittent")]).tl.lexicon).toBe(lexicon.contentId);
  });
});

describe("poll times (#31)", () => {
  it("spreads the checks evenly inside the step: one per interval, or the count given", () => {
    const { tl } = run([step("a", "sear", "10 min", "intermittent")]);
    const a = task(tl, "a");
    expect(a.polls?.map((t) => t - a.start)).toEqual([100, 200, 300, 400, 500]);
    const once = task(run([step("b", "sear", "10 min", { class: "intermittent", polls: "1" })]).tl, "b");
    expect(once.polls?.map((t) => t - once.start)).toEqual([300]);
    const short = task(run([step("c", "sear", "1 min", "intermittent")]).tl, "c");
    expect(short.polls?.map((t) => t - short.start)).toEqual([30]);
  });

  it("staggers the checks of steps that run together so no two collide", () => {
    const { tl } = run([step("a", "sear", "10 min", "intermittent"), step("b", "sear", "10 min", "intermittent")]);
    const a = task(tl, "a");
    const b = task(tl, "b");
    expect(overlap(a, b)).toBe(true);
    const all = [...(a.polls ?? []), ...(b.polls ?? [])].sort((x, y) => x - y);
    expect(all).toHaveLength(10);
    for (let i = 1; i < all.length; i++) expect((all[i] ?? 0) - (all[i - 1] ?? 0)).toBeGreaterThanOrEqual(20);
  });

  it("gives no poll times to active or passive steps", () => {
    const { tl } = run([step("a", "sear", "10 min", "active"), step("p", "sear", "10 min", "passive")]);
    expect(task(tl, "a").polls).toBeUndefined();
    expect(task(tl, "p").polls).toBeUndefined();
  });

  it("moves the checks with their step when the cook replans", () => {
    const { tl, exp, library } = run([step("a", "sear", "10 min", "intermittent")]);
    const before = task(tl, "a");
    expect(before.polls).toHaveLength(5);
    const late = replan(exp, library, tl, { now: before.start + 60, done: [], running: [] }, { lexicon });
    const after = task(late, "a");
    expect(after.start).toBe(before.start + 60);
    expect(after.polls).toEqual(before.polls?.map((t) => t + 60));
  });
});

describe("without a lexicon (#31)", () => {
  it("leaves intermittent steps hands-off, with no poll times and no lexicon id", () => {
    const { tl } = run([step("a", "sear", "10 min", "intermittent")], {});
    expect(task(tl, "a").load).toBe(0);
    expect(task(tl, "a").polls).toBeUndefined();
    expect(tl.lexicon).toBeUndefined();
  });

  it("says why they're hands-off", () => {
    const { tl } = run([step("a", "sear", "10 min", "intermittent")], {});
    expect(tl.issues).toEqual(["1 intermittent step(s) are treated as hands-off without a Technique lexicon: a"]);
  });
});

describe("fixtures with the lexicon (#31)", () => {
  it("schedule in both modes without breaking order, the cook, or the equipment, deterministically", () => {
    for (const impl of lib.implementations.values()) {
      if (impl.maturity === "L0") continue;
      const exp = expand(lib, impl.id);
      for (const mode of ["jit", "relaxed"] as const) {
        const tl = schedule(exp, lib, { equipment, mode, lexicon });
        const hard = tl.issues.filter((i) =>
          /starts before|over-books|ends after|needs the .* while|isn't heated|no polling defaults/.test(i),
        );
        expect(hard, `${impl.id} ${mode}`).toEqual([]);
        expect(schedule(exp, lib, { equipment, mode, lexicon })).toEqual(tl);
      }
    }
  });
});

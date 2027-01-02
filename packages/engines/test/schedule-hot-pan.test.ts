import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { schedule, validateTimeline, type Timeline } from "../src/schedule/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));

const M = 60;
const H = 3600;

function task(timeline: Timeline, node: string) {
  const found = timeline.tasks.find((t) => t.node === node);
  if (!found) throw new Error(`Missing task ${node}`);
  return found;
}

interface Example {
  readonly type?: string;
  readonly technique?: string;
  readonly max?: string;
  readonly prep?: boolean;
  readonly simmer?: boolean;
  readonly differentSlot?: boolean;
  readonly afterOnly?: boolean;
}

function example(options: Example = {}) {
  const type = options.type ?? "pressure-cooker";
  const prep = options.prep ?? false;
  const simmer = options.simmer ?? false;
  const source = simmer ? "simmer" : "z_cook";

  const impl = Implementation.parse({
    id: "hot-pan-freshness",
    produces: [{ port: "out", product: productId("water") }],
    params: {},
    equipment: {
      vessel: { type: equipmentId(type) },
      ...(options.differentSlot ? { other: { type: equipmentId(type) } } : {}),
    },
    nodes: [
      ...(prep
        ? [
            {
              id: "a_chop",
              kind: "op",
              technique: techniqueId("chop"),
              text: "Chop the herbs.",
              time: { attention: "active", duration: "3 min" },
            },
          ]
        : []),
      {
        id: "z_cook",
        kind: "op",
        technique: techniqueId(options.technique ?? "saute"),
        text: "Cook the aromatics.",
        uses: ["vessel"],
        time: { attention: "active", duration: "4 min" },
        ...(options.max !== undefined ? { storage: [{ max: options.max }] } : {}),
      },
      ...(simmer
        ? [
            {
              id: "simmer",
              kind: "op",
              technique: techniqueId("simmer"),
              text: "Simmer the sauce.",
              in: ["z_cook"],
              uses: ["vessel"],
              time: { attention: "passive", duration: "15 min" },
            },
          ]
        : []),
      {
        id: "finish",
        kind: "op",
        technique: techniqueId("mix"),
        text: "Finish the sauce.",
        uses: [options.differentSlot ? "other" : "vessel"],
        ...(options.afterOnly ? { after: [source] } : { in: [source, ...(prep ? ["a_chop"] : [])] }),
        time: { attention: "active", duration: "1 min" },
      },
    ],
    outputs: { out: { from: "finish" } },
  });

  const lib = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [impl] }]);
  return { lib, exp: expand(lib, impl.id) };
}

/** Force the cooking step to finish exactly `wait` seconds before the draw. */
function waiting(wait: number, options: Example = {}) {
  const { lib, exp } = example(options);
  const end = -M - wait;
  const timeline = schedule(exp, lib, {
    available: [
      [end - 4 * M, end],
      [-M, 0],
    ],
  });

  expect(task(timeline, "z_cook").end).toBe(end);
  expect(task(timeline, "finish").start).toBe(-M);
  return { lib, exp, timeline };
}

describe("hot-pan freshness", () => {
  it.each([
    ["roast", "cast-iron-skillet"],
    ["bake", "dutch-oven"],
  ] as const)("counts the wait after %s in a %s", (technique, type) => {
    const { timeline } = waiting(12 * M, { type, technique });
    expect(timeline.goals.F).toBe(1.2);
    expect(timeline.issues).toEqual([]);
  });
  it.each(["mix", "strain", "transfer"])("does not infer hot holding from %s in a reused pot", (technique) => {
    const { timeline } = waiting(12 * M, { type: "pot", technique });
    expect(timeline.goals.F).toBe(0.1);
    expect(timeline.issues).toEqual([]);
  });
  it("finishes competing prep before cooking and draws immediately from the hot cooker", () => {
    // The prep sorts first by path, so ordinary equal priorities put it
    // immediately before finish in the backward placement.
    const { lib, exp } = example({ prep: true });
    const timeline = schedule(exp, lib);
    const prep = task(timeline, "a_chop");
    const cook = task(timeline, "z_cook");
    const finish = task(timeline, "finish");

    expect(prep.end).toBeLessThanOrEqual(cook.start);
    expect(cook.end).toBe(finish.start);
    // Only the chopped herbs wait, for four minutes of their two hours.
    expect(timeline.goals.F).toBe(0.033);
    expect(timeline.issues).toEqual([]);
    expect(validateTimeline(exp, lib, timeline)).toEqual([]);
  });

  it("keeps prep inside a hands-off simmer when it fits", () => {
    const { lib, exp } = example({ prep: true, simmer: true });
    const timeline = schedule(exp, lib);
    const prep = task(timeline, "a_chop");
    const simmer = task(timeline, "simmer");
    const finish = task(timeline, "finish");

    expect(task(timeline, "z_cook").end).toBe(simmer.start);
    expect(prep.start).toBeGreaterThanOrEqual(simmer.start);
    expect(prep.end).toBeLessThanOrEqual(simmer.end);
    expect(prep.end).toBe(finish.start);
    expect(simmer.end).toBe(finish.start);
    expect(timeline.goals.F).toBe(0);
    expect(timeline.issues).toEqual([]);
    expect(validateTimeline(exp, lib, timeline)).toEqual([]);
  });

  it.each(["pot", "pan", "pressure-cooker"])(
    "scores a twelve-minute wait in a %s against ten minutes without a kitchen",
    (type) => {
      const { lib, exp, timeline } = waiting(12 * M, { type });

      expect(timeline.goals.F).toBe(1.2);
      expect(timeline.issues).toEqual([]);
      expect(task(timeline, "z_cook").imputedKeep).toBeUndefined();
      expect(validateTimeline(exp, lib, timeline)).toEqual([]);
    },
  );

  it("retains the imputed two-hour hard limit and its reporting threshold", () => {
    const atLimit = waiting(2 * H);
    expect(atLimit.timeline.goals.F).toBe(12);
    expect(task(atLimit.timeline, "z_cook").imputedKeep).toBe(2 * H);
    expect(atLimit.timeline.issues).toEqual([]);
    expect(validateTimeline(atLimit.exp, atLimit.lib, atLimit.timeline)).toEqual([]);

    const over = waiting(2 * H + M);
    expect(validateTimeline(over.exp, over.lib, over.timeline)).toEqual([
      "z_cook: waits 2 h 1 min for finish, but keeps 2 h (imputed: no storage limit is written; set one on the recipe)",
    ]);
  });

  it("uses a written max for both freshness and validity", () => {
    const within = waiting(12 * M, { max: "30 min" });
    expect(within.timeline.goals.F).toBe(0.4);
    expect(within.timeline.issues).toEqual([]);
    expect(validateTimeline(within.exp, within.lib, within.timeline)).toEqual([]);

    const over = waiting(31 * M, { max: "30 min" });
    expect(over.timeline.goals.F).toBe(1.033);
    expect(validateTimeline(over.exp, over.lib, over.timeline)).toEqual([
      "z_cook: waits 31 min for finish, but keeps 30 min",
    ]);
  });

  it("distinguishes a written two-hour max from an imputed one", () => {
    const { timeline } = waiting(12 * M, { max: "2 h" });
    expect(timeline.goals.F).toBe(0.1);
    expect(timeline.issues).toEqual([]);
  });

  it("does not prioritize the hot pan over prep when its written max is two hours", () => {
    const { lib, exp } = example({ prep: true, max: "2 h" });
    const timeline = schedule(exp, lib);

    expect(task(timeline, "z_cook").end).toBe(task(timeline, "a_chop").start);
    expect(task(timeline, "a_chop").end).toBe(task(timeline, "finish").start);
    expect(timeline.goals.F).toBe(0.025);
    expect(validateTimeline(exp, lib, timeline)).toEqual([]);
  });

  it("keeps the ordinary freshness allowance for different slots of the same type", () => {
    const { timeline } = waiting(12 * M, { differentSlot: true });
    expect(timeline.goals.F).toBe(0.1);
    expect(timeline.issues).toEqual([]);
  });

  it("keeps the ordinary freshness allowance for an ordering-only edge", () => {
    const { timeline } = waiting(12 * M, { afterOnly: true });
    expect(timeline.goals.F).toBe(0.1);
    expect(timeline.issues).toEqual([]);
  });

  it("keeps the ordinary freshness allowance for a shared non-cooking slot", () => {
    const { timeline } = waiting(12 * M, { type: "plate" });
    expect(timeline.goals.F).toBe(0.1);
    expect(timeline.issues).toEqual([]);
  });
});

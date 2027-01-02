// Target: packages/engines/test/interjections.test.ts
import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, Interjection, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand, graphIssues } from "../src/core/index.ts";
import {
  type Timeline,
  replan,
  renderTimeline,
  schedule,
  startPrerequisites,
  validateTimeline,
} from "../src/schedule/index.ts";

const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(fixtures)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(read(join(fixtures, f)))),
);

const task = (tl: Timeline, node: string) => {
  const found = tl.tasks.find((t) => t.node === node);
  if (!found) throw new Error(`no task ${node}`);
  return found;
};

const op = (id: string, duration: string, attention: string, extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("simmer"),
  text: id,
  time: { attention, duration },
  ...extra,
});

/** A hands-off pot that \`chop\` (active) adds into. */
const soup = (interject: unknown, attention = "passive", chop = "5 min") =>
  Implementation.parse({
    id: "soup",
    params: {},
    produces: [{ port: "out", product: productId("water") }],
    nodes: [
      op("boil", "10 min", "passive"),
      op("chop", chop, "active"),
      op("simmer", "20 min", attention, { in: ["boil", { from: "chop", interject }] }),
    ],
    outputs: { out: { from: "simmer", storage: [{ max: "1 h" }] } },
  });

const run = (interject: unknown, attention?: string) => {
  const l = buildLibrary([{ format: "recipe-graph/2.0", implementations: [soup(interject, attention)] }]);
  const exp = expand(l, "soup");
  return { l, exp, tl: schedule(exp, l) };
};

/** Additions as seconds after the step starts. */
const offsets = (tl: Timeline, node: string) =>
  (task(tl, node).additions ?? []).map((a) => a.at - task(tl, node).start);

describe("interjection notation", () => {
  it.each([{ before: "end", for: "~30 s" }, { at: "5 min" }, { at: "50 %" }, { every: "2 min", cost: "30 s" }])(
    "accepts %o",
    (value) => {
      expect(Interjection.safeParse(value).success).toBe(true);
    },
  );

  it.each([
    { before: "start", for: "30 s" },
    { before: "end" },
    { at: "5 min", every: "2 min" },
    { at: "5 min", note: "x" },
    { every: 2 },
    {},
  ])("rejects %o", (value) => {
    expect(Interjection.safeParse(value).success).toBe(false);
  });

  it.each([
    [{ at: "5 g" }, "not a duration"],
    [{ every: "2 [cup_us]" }, "not a duration"],
    [{ before: "end", for: "3 g" }, "not a duration"],
    [{ at: "1 min", cost: "1 g" }, "not a duration"],
    [{ at: "0 %" }, "outside (0, 100] %"],
    [{ at: "150 %" }, "outside (0, 100] %"],
    [{ at: "21 min" }, "past the step's 20 min"],
  ])("the graph check reports %o", (interject, message) => {
    expect(graphIssues(soup(interject)).join("\\n")).toContain(message);
  });

  it("the graph check accepts a point inside the step", () => {
    expect(graphIssues(soup({ at: "20 min" }))).toEqual([]);
  });
});

describe("scheduling interjections", () => {
  it.each([
    [{ at: "5 min" }, [300]],
    [{ at: "50 %" }, [600]],
    [{ before: "end", for: "30 s" }, [1170]],
    [{ every: "6 min" }, [360, 720, 1080]],
  ])("places %o", (interject, expected) => {
    const { tl, exp, l } = run(interject);
    expect(offsets(tl, "simmer")).toEqual(expected);
    expect(startPrerequisites(exp, l, tl).get("simmer")).toEqual(["boil"]);
    expect(task(tl, "simmer").additions?.every((a) => a.from === "chop" && a.cost === 15)).toBe(true);
    expect(validateTimeline(exp, l, tl)).toEqual([]);
  });

  it("lets the input's step overlap the step it enters", () => {
    const { tl } = run({ at: "10 min" });
    expect(task(tl, "chop").end).toBe(task(tl, "simmer").start + 600);
    expect(task(tl, "boil").end).toBeLessThanOrEqual(task(tl, "simmer").start);
  });

  it("finishes the input's step before the first of repeated additions", () => {
    const { tl } = run({ every: "6 min" });
    expect(task(tl, "chop").end).toBeLessThanOrEqual(task(tl, "simmer").start + 360);
  });

  it("keeps an addition inside the step when it is due at the end", () => {
    const { tl } = run({ at: "100 %" });
    expect(offsets(tl, "simmer")).toEqual([1185]);
  });

  it("adds no load on an active step", () => {
    const active = run({ at: "5 min" }, "active").tl;
    expect(active.issues).toEqual([]);
    expect(offsets(active, "simmer")).toEqual([300]);
    expect(task(active, "simmer").load).toBe(100);
    expect(task(active, "chop").end).toBeLessThanOrEqual(task(active, "simmer").start);
  });

  it("leaves the input to the last moment before a late addition", () => {
    const { tl } = run({ before: "end", for: "15 s" });
    // Chopping (5 min) ends as the 15 s addition starts, just before serving.
    expect(tl.goals.S).toBe(315);
  });

  it.each([
    [{ every: "30 min" }, "which never comes"],
    [{ at: "25 min" }, "past the step's"],
    [{ before: "end", for: "25 min" }, "past the step's"],
  ])("reports %o", (interject, message) => {
    expect(run(interject).tl.issues.join("\\n")).toContain(message);
  });

  it("moves additions with a replanned step", () => {
    const { l, exp, tl } = run({ at: "5 min" });
    const later = replan(exp, l, tl, { now: 0, done: [], running: [] });
    expect(offsets(later, "simmer")).toEqual([300]);
    expect(task(later, "simmer").start).toBeGreaterThanOrEqual(0);
  });

  it("keeps opaque preheat event IDs even when they match an addition's name", () => {
    const { l, exp, tl } = run({ at: "5 min" });
    const preheats = ["simmer+1", "simmer+1#2"].map((node, i) => ({
      node,
      kind: "preheat" as const,
      target: "oven",
      start: -3000 + i * 600,
      end: -2400 + i * 600,
      load: 0,
      resources: ["oven"],
      range: { min: 600, max: 600 },
    }));
    const saved = { ...tl, tasks: [...preheats, ...tl.tasks] };
    const replay = replan(exp, l, saved, { now: -1800, done: preheats, running: [] });
    expect(replay.tasks).toEqual(saved.tasks);
    expect(validateTimeline(exp, l, replay)).toEqual([]);
  });

  it("adds pasta's garlic 30 s before the bacon is done", () => {
    const exp = expand(lib, "spaghetti-carbonara-bacon");
    const tl = schedule(exp, lib);
    const bacon = task(tl, "brown_bacon");
    expect(bacon.additions).toEqual([{ from: "mince_garlic", at: bacon.end - 30, cost: 15 }]);
    expect(renderTimeline(tl, exp, 18 * 60)).toContain("add mince_garlic");
  });
});

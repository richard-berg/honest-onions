import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Bundle, EquipmentSnapshot, EquipmentTypes, parseStrictJson } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import {
  type ItemBindings,
  type ItemUse,
  itemStateIssues,
  schedule,
  validateTimeline,
  replan,
} from "../src/schedule/index.ts";

const task = (node: string, start: number, end: number) => ({ node, kind: "step" as const, start, end });
const times = [task("coat", 0, 30), task("remove", 30, 40), task("finish", 50, 60)];
const pan = (entries: Record<string, ItemUse>): ItemBindings =>
  new Map([["pan", { type: "pan", uses: new Map(Object.entries(entries)) }]]);
const coat = { effects: { heat: { value: "hot", maxAge: 20 }, residue: { value: "fond" } } };
const finish = { requires: { heat: "hot", residue: "fond" } };

describe("effects on assigned items", () => {
  it("retains separate facts after release, checking the inclusive maximum age at the next use", () => {
    const uses = pan({ finish, coat });
    expect(itemStateIssues([...times].reverse(), uses)).toEqual([]);
    expect(itemStateIssues([...times.slice(0, 2), task("finish", 51, 61)], uses)).toEqual([
      "finish: pan heat=hot expired",
    ]);
  });
  it("a declared removal clears only that fact", () => {
    expect(itemStateIssues(times, pan({ coat, remove: { effects: { residue: null } }, finish }))).toEqual([
      "finish: pan needs residue=fond",
    ]);
  });
  it("later effects replace earlier ones without inheriting their lifetimes", () => {
    expect(itemStateIssues(times, pan({ coat, remove: { effects: { heat: { value: "warm" } } }, finish }))).toEqual([
      "finish: pan needs heat=hot",
    ]);
  });
  it("rejects an invalid lifetime and does not keep the fact", () => {
    expect(
      itemStateIssues(
        times,
        pan({ coat: { effects: { heat: { value: "hot", maxAge: -1 } } }, finish: { requires: { heat: "hot" } } }),
      ),
    ).toEqual(["coat: invalid lifetime for pan heat", "finish: pan needs heat=hot"]);
  });
  it("requires the same item through the end of a hold, including its final use", () => {
    const occupied = { ...coat, holdUntil: "finish" };
    expect(itemStateIssues(times, pan({ coat: occupied, finish }))).toEqual([]);
    expect(itemStateIssues(times, pan({ coat: occupied, remove: {}, finish }))).toEqual([
      "remove: pan is occupied by coat",
    ]);
    expect(itemStateIssues(times, pan({ coat: occupied }))).toEqual(["coat: pan cannot be held until finish"]);
    expect(itemStateIssues(times, pan({ finish: { holdUntil: "coat" }, coat }))).toEqual([
      "finish: pan cannot be held until coat",
    ]);
    expect(itemStateIssues(times, pan({ absent: {} }))).toEqual(["absent: missing task for pan"]);
  });
  it("refuses ambiguous or invalid timing for an assigned task", () => {
    for (const tasks of [
      [task("coat", 30, 20)],
      [task("coat", 0, Number.NaN)],
      [task("coat", 0, 10), task("coat", 20, 30)],
    ])
      expect(itemStateIssues(tasks, pan({ coat }))).toEqual(["coat: invalid task interval for pan"]);
  });
  it("rejects simultaneous zero-time uses including cyclic holds", () => {
    const at = [task("a", 0, 0), task("b", 0, 0)];
    expect(itemStateIssues(at, pan({ a: { holdUntil: "b" }, b: { holdUntil: "a" } }))).toContain(
      "b: ambiguous simultaneous use of pan",
    );
  });
  it("diagnoses malformed holds and unordered fact maps consistently", () => {
    const at = [task("a", 0, 1), task("b", 2, 3), task("b", 10, 12), task("c", 3, 4)];
    const uses = pan({ a: { holdUntil: "b", requires: { z: "last", a: "first" } }, b: {}, c: {} });
    const problems = itemStateIssues(at, uses);
    expect(problems).toEqual(itemStateIssues(at.reverse(), uses));
    expect(problems).toEqual([
      "b: invalid task interval for pan",
      "a: pan needs a=first",
      "a: pan needs z=last",
      "a: pan cannot be held until b",
    ]);
  });
  it("protects the handoff from a zero-duration use before the recipient", () => {
    expect(
      itemStateIssues(
        [task("coat", 0, 10), task("remove", 20, 20), task("finish", 20, 30)],
        pan({ coat: { holdUntil: "finish" }, remove: {}, finish: {} }),
      ),
    ).toEqual(["remove: pan is occupied by coat"]);
  });
  it("a simultaneous task cannot rely on an effect before completion", () => {
    expect(itemStateIssues([task("coat", 0, 30), task("finish", 20, 45)], pan({ coat, finish }))).toEqual([
      "finish: pan is occupied by coat",
      "finish: pan needs heat=hot",
      "finish: pan needs residue=fond",
    ]);
  });
});

describe("the guava siphon from charging through service", () => {
  const bundle = Bundle.parse(
    parseStrictJson(readFileSync(new URL("../../../fixtures/recipes/plated.json", import.meta.url), "utf8")),
  );
  const lib = buildLibrary([bundle]);
  const exp = expand(lib, "guava-alinea");
  const pressure = { effects: { pressure: { value: "pressurized" } }, holdUntil: "pour" };
  const serve = { requires: { pressure: "pressurized" } };
  function binding(same: boolean): ItemBindings {
    const first = new Map<string, ItemUse>([["soda/charge", pressure]]);
    const second = new Map<string, ItemUse>();
    (same ? first : second).set("pour", serve);
    return new Map([
      ["first", { type: "e-442kf796n5q", uses: first }],
      ["second", { type: "e-442kf796n5q", uses: second }],
    ]);
  }
  it("returns a diagnostic if an edited timeline omits an assigned operation", () => {
    const original = schedule(exp, lib);
    expect(
      validateTimeline(
        exp,
        lib,
        { ...original, tasks: original.tasks.filter((t) => t.node !== "pour") },
        { items: binding(true) },
      ),
    ).toContain("pour: missing task for first");
  });
  it("keeps the charged contents of a single siphon until dispensing", () => {
    const registry = buildEquipmentRegistry(
      EquipmentTypes.parse(
        parseStrictJson(readFileSync(new URL("../../reference-data/equipment-types.json", import.meta.url), "utf8")),
      ).equipment_types,
    );
    const kitchen = resolveEquipment(
      EquipmentSnapshot.parse({
        format: "recipe-graph/2.0",
        id: "k",
        name: "K",
        items: [{ type: "e-442kf796n5q", count: 1 }],
      }),
      registry,
    );
    const equipment = { kitchen, registry };
    const clean = "clean@e-442kf796n5q";
    const unbound = schedule(exp, lib, { equipment });
    expect(unbound.tasks.some((t) => t.node === clean)).toBe(true);
    expect(validateTimeline(exp, lib, unbound, { equipment, items: binding(false) })).toContain(
      "second: only 1 of type e-442kf796n5q available",
    );
    const opts = { equipment, items: binding(true) };
    const planned = schedule(exp, lib, opts);
    expect(planned.tasks.some((t) => t.node === clean)).toBe(false);
    expect(validateTimeline(exp, lib, planned, opts).filter((x) => x.includes(clean))).toEqual([]);
    expect(validateTimeline(exp, lib, unbound, opts)).toContain(clean + ": first is occupied by soda/charge");
    const edited = {
      ...unbound,
      tasks: unbound.tasks.map((t) => (t.node === clean ? { ...t, resources: ["cook"] } : t)),
    };
    expect(validateTimeline(exp, lib, edited, opts)).toContain(clean + ": first is occupied by soda/charge");
    const opaque = edited.tasks.map((t) => (t.kind === "clean" ? { ...t, node: "event-17" } : t));
    expect(itemStateIssues(opaque, opts.items, equipment)).toContain("event-17: first is occupied by soda/charge");
    const now = Math.min(...planned.tasks.map((t) => t.start)) - 1;
    expect(replan(exp, lib, planned, { now, done: [], running: [] }, opts).tasks.some((t) => t.node === clean)).toBe(
      false,
    );
  });
  it("keeps pressure on the item during storage and checks service on the original and replanned timeline", () => {
    const items = binding(true);
    const planned = schedule(exp, lib, { items });
    expect(planned.tasks.find((t) => t.node === "soda/charge")!.end).toBeLessThanOrEqual(
      planned.tasks.find((t) => t.node === "pour")!.start,
    );
    expect(itemStateIssues(planned.tasks, items)).toEqual([]);
    const wrong = { items: binding(false) };
    const wanted = ["soda/charge: first cannot be held until pour", "pour: second needs pressure=pressurized"];
    expect(schedule(exp, lib, wrong).issues).toEqual(expect.arrayContaining(wanted));
    expect(validateTimeline(exp, lib, planned, wrong)).toEqual(expect.arrayContaining(wanted));
    const now = Math.min(...planned.tasks.map((t) => t.start)) - 1;
    expect(replan(exp, lib, planned, { now, done: [], running: [] }, wrong).issues).toEqual(
      expect.arrayContaining(wanted),
    );
  });
});

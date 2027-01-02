import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { focusSteps } from "../src/render/index.ts";
import {
  renderTimeline,
  replan,
  schedule,
  scheduleProblem,
  stationDataOf,
  validateTimeline,
  type ScheduleOptions,
} from "../src/schedule/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

const ref = join(import.meta.dirname, "../../reference-data/stations.json");
const data = stationDataOf(parseStrictJson(readFileSync(ref, "utf8")));
const stations = { ...data, stations: [...data.stations, { id: "patio", equipment: [] }] };
const places = new Map([["outdoor-grill", "patio"]]);
const people = {
  assigned: new Map([
    ["grill", "Ada"],
    ["finish", "Ben"],
  ]),
  roles: new Map([
    ["Ada", ["cook"]],
    ["Ben", ["guest"]],
  ] as const),
  available: new Map([
    ["Ada", [[-600, 0]]],
    ["Ben", [[-60, 0]]],
  ] as const),
};
const opts: ScheduleOptions = { stations, service: { places, people } };

const water = productId("water");
const impl = Implementation.parse({
  id: "outside",
  produces: [{ port: "out", product: water }],
  params: {},
  equipment: { bowl: { type: equipmentId("bowl") } },
  nodes: [
    { id: "water", kind: "input", product: water, qty: "1 L" },
    {
      id: "grill",
      kind: "op",
      text: "Grill.",
      technique: techniqueId("grill"),
      in: ["water"],
      uses: ["bowl"],
      place: "outdoor-grill",
      role: "cook",
      time: { attention: "active", duration: "2 min" },
    },
    {
      id: "finish",
      kind: "op",
      text: "Finish your portion.",
      technique: techniqueId("serve"),
      in: ["grill"],
      uses: ["bowl"],
      actor: "cook",
      role: "guest",
      time: { attention: "active", duration: "1 min" },
    },
  ],
  outputs: { out: { from: "finish" } },
});
const lib = buildLibrary([
  Bundle.parse({
    format: "recipe-graph/2.0",
    products: [{ id: water, slug: "water", name: "Water" }],
    implementations: [impl],
  }),
]);
const exp = expand(lib, impl.id);

describe("service assignments for one Cook", () => {
  it("uses the bound station ahead of the equipment station, keeping one lane across a handoff", () => {
    expect(exp.issues).toEqual([]);
    const tl = schedule(exp, lib, opts);
    expect(tl.issues).toEqual([]);
    expect(tl.tasks).toMatchObject([
      { node: "grill", start: -210, end: -90, assignment: { person: "Ada", station: "patio" } },
      { node: "move@counter", start: -90, end: -60, kind: "move", target: "counter" },
      { node: "finish", start: -60, end: 0, assignment: { person: "Ben" } },
    ]);
    expect(validateTimeline(exp, lib, tl, opts)).toEqual([]);
    const problem = scheduleProblem(exp, lib, opts);
    expect(problem.tasks.find((t) => t.node === "grill")).toMatchObject({
      station: "patio",
      assignment: { person: "Ada" },
    });
    expect(renderTimeline(tl, exp, 1080)).toContain("Ada      grill (Grill.) at patio");
    expect(focusSteps(tl, exp, lib).at(-1)?.text).toContain("Assigned to Ben.");
  });

  it("adds the walk when a previously adjacent grill step moves to the patio", () => {
    const shared = schedule(exp, lib, {
      stations,
      service: { places: new Map([["outdoor-grill", "counter"]]), people },
    });
    expect(shared.issues).toEqual([]);
    expect(shared.tasks).toMatchObject([
      { node: "grill", end: -60, assignment: { station: "counter" } },
      { node: "finish", start: -60 },
    ]);
    const moved = replan(exp, lib, shared, { now: -600, done: [], running: [] }, opts);
    expect(moved.tasks).toMatchObject([
      { node: "grill", end: -60, assignment: { station: "patio" } },
      { node: "move@counter", start: -60, end: -30 },
      { node: "finish", start: -30, end: 30 },
    ]);
    expect(moved.issues).toContain("finish: ends 30 s after serving");
  });

  it("reports missing and unknown bindings without using another person or station", () => {
    const tl = schedule(exp, lib);
    expect(tl.issues).toEqual([
      "grill: no station assigned for place outdoor-grill",
      "grill: no person assigned for role cook",
      "finish: no person assigned for role guest",
    ]);
    expect(validateTimeline(exp, lib, tl)).toEqual(tl.issues);
    expect(renderTimeline(tl, exp, 1080)).toContain("unassigned finish");
    const service = {
      places,
      people: {
        ...people,
        assigned: new Map([
          ["grill", "Ben"],
          ["finish", "Eve"],
        ]),
      },
    };
    const invalid = schedule(exp, lib, { stations: data, service });
    expect(invalid.issues).toEqual([
      "grill: unknown station patio for place outdoor-grill",
      "grill: Ben does not have role cook",
      "finish: unknown person Eve",
    ]);
    expect(invalid.tasks.every((t) => t.assignment === undefined)).toBe(true);
  });

  it("checks only selected ops, including place-only steps performed by an appliance", () => {
    const variant = Implementation.parse({
      ...impl,
      nodes: [
        ...impl.nodes.map((n) => (n.id === "grill" ? { ...n, role: undefined, actor: "appliance" } : n)),
        {
          id: "service",
          kind: "choice",
          default: "omit",
          options: { include: { inline: ["finish"], result: "finish" }, omit: { inline: [], result: "grill" } },
        },
      ],
      outputs: { out: { from: "service" } },
    });
    const custom = { ...lib, implementations: new Map([[variant.id, variant]]) };
    const selected = expand(custom, variant.id);
    const tl = schedule(selected, custom, { stations, service: { places, people: { ...people, roles: new Map() } } });
    expect(tl.issues).toEqual([]);
    expect(tl.tasks).toHaveLength(1);
    expect(tl.tasks[0]?.assignment).toEqual({ station: "patio" });
    const all = expand(custom, variant.id, { choose: { service: "include" } });
    expect(schedule(all, custom, { stations, service: { places } }).issues).toEqual([
      "finish: no person assigned for role guest",
    ]);
  });

  it("rejects stale assignment text when the Cook changes the chosen performer", () => {
    const tl = schedule(exp, lib, opts);
    const changed = {
      stations,
      service: {
        places,
        people: {
          ...people,
          assigned: new Map([
            ["grill", "Ada"],
            ["finish", "Ada"],
          ]),
          roles: new Map([["Ada", ["cook", "guest"]]] as const),
        },
      },
    };
    expect(validateTimeline(exp, lib, tl, changed)).toEqual([
      "finish: service assignment differs from this Cook's bindings",
    ]);
    const fresh = replan(exp, lib, tl, { now: -600, done: [], running: [] }, changed);
    expect(fresh.tasks.at(-1)?.assignment).toEqual({ person: "Ada" });
    expect(validateTimeline(exp, lib, fresh, changed)).toEqual([]);
  });

  it("clears the legacy missing-owner warning when the assigned guest becomes known", () => {
    const places = new Map([["outdoor-grill", "counter"]]);
    const plan = schedule(exp, lib, { stations, service: { places } });
    const saved = {
      ...plan,
      tasks: plan.tasks.filter((task) => task.node !== "grill"),
      issues: ["finish: no person assigned", "finish: missing task for tray"],
    };
    const next = replan(exp, lib, saved, { now: 0, done: [], running: [] }, { stations, service: { places }, people });
    expect(next.tasks).toMatchObject([{ node: "finish", assignment: { person: "Ben" } }]);
    expect(next.issues).toEqual(["finish: missing task for tray", "grill: missing task"]);
  });

  const unavailable = "Ben: finish: needs the cook, but runs outside the availability windows";
  it.each([
    { from: "Ben", to: "Ada", before: [unavailable], after: [] },
    { from: "Ada", to: "Ben", before: [], after: [unavailable] },
    {
      from: "Eve",
      to: undefined,
      before: ["finish: unknown person Eve"],
      after: ["finish: no person assigned for role guest"],
    },
  ])(
    "refreshes an incomplete plan's owner warnings from $from to $to at the saved times",
    ({ from, to, before, after }) => {
      const places = new Map([["outdoor-grill", "counter"]]);
      const roster = (name?: string) => {
        const assigned = new Map([["grill", "Ada"]]);
        if (name) assigned.set("finish", name);
        return {
          assigned,
          roles: new Map([
            ["Ada", ["cook", "guest"]],
            ["Ben", ["guest"]],
          ] as const),
          available: new Map([
            ["Ada", []],
            ["Ben", [[-120, -60]]],
          ] as const),
        };
      };
      const initial = schedule(exp, lib, { stations, service: { places, people: roster(from) } });
      expect(initial.issues).toEqual(before);
      const edited = { ...initial, tasks: initial.tasks.filter((t) => t.node !== "grill") };
      const options = { stations, service: { places }, people: roster(to) };
      const next = replan(exp, lib, edited, { now: 0, done: [], running: [] }, options);
      expect(next.tasks).toMatchObject([{ node: "finish", start: -60, end: 0 }]);
      expect(next.tasks[0]?.assignment?.person).toBe(to);
      expect(next.tasks[0]?.assignment?.unavailable).toBe(to === "Ben" ? true : undefined);
      expect(next.issues).toEqual(["grill: missing task", ...after]);
      expect(new Set(validateTimeline(exp, lib, next, options))).toEqual(new Set(next.issues));
    },
  );

  it.each([
    { name: "Eve", before: "finish: unknown person Eve" },
    { name: "Ben", before: unavailable },
  ])("rechecks a deleted step assigned to $name without dropping unrelated warnings", ({ name, before }) => {
    const places = new Map([["outdoor-grill", "counter"]]);
    const assigned = new Map([["grill", "Ada"]]);
    const initial = schedule(exp, lib, {
      stations,
      service: {
        places,
        people: {
          ...people,
          assigned: new Map(assigned).set("finish", name),
          available: new Map([
            ["Ada", []],
            ["Ben", [[-120, -60]]],
          ] as const),
        },
      },
    });
    expect(initial.issues).toEqual([before]);
    const unrelated = "finish: missing task for tray";
    const edited = {
      ...initial,
      tasks: initial.tasks.filter((task) => task.node !== "finish"),
      issues: [...initial.issues, unrelated],
    };
    const next = replan(
      exp,
      lib,
      edited,
      { now: 0, done: [], running: [] },
      {
        stations,
        service: { places },
        people: { ...people, assigned, available: new Map([["Ada", []]]) },
      },
    );
    expect(next.issues).toEqual([unrelated, "finish: missing task", "finish: no person assigned for role guest"]);
  });

  it("checks a guest's availability for additions inside a safe passive step", () => {
    const variant = Implementation.parse({
      ...impl,
      nodes: [
        { id: "water", kind: "input", product: water, qty: "1 L" },
        {
          id: "finish",
          kind: "op",
          text: "Rest and add water halfway through.",
          technique: techniqueId("rest"),
          role: "guest",
          in: [{ from: "water", interject: { at: "5 min" } }],
          time: { attention: "passive", duration: "10 min" },
        },
      ],
    });
    const custom = { ...lib, implementations: new Map([[variant.id, variant]]) };
    const selected = expand(custom, variant.id);
    expect(selected.issues).toEqual([]);
    const available = new Map([
      [
        "Ben",
        [
          [-600, -500],
          [-100, 0],
        ],
      ],
    ] as const);
    const limited = { service: { people: { ...people, available } } };
    const tl = schedule(selected, custom, limited);
    expect(tl.tasks).toMatchObject([{ start: -600, end: 0, load: 0, additions: [{ at: -300 }] }]);
    const issues = ["Ben: finish+1: needs the cook, but runs outside the availability windows"];
    expect(tl.issues).toEqual(issues);
    expect(validateTimeline(selected, custom, tl, limited)).toEqual(issues);
    expect(renderTimeline(tl, selected, 1080)).toContain("Ben (unavailable) add water to finish");
    const fresh = replan(selected, custom, tl, { now: -600, done: [], running: [] }, limited);
    expect(fresh.issues).toEqual(issues);
    expect(fresh.tasks[0]?.assignment).toEqual({ person: "Ben", unavailable: true });
  });

  it("rejects missing service assignments and missing stations", () => {
    const tl = schedule(exp, lib, opts);
    const tasks = tl.tasks.map(({ assignment: _assignment, ...t }) =>
      t.node === "grill" ? { ...t, assignment: { person: "Ada" } } : t,
    );
    expect(validateTimeline(exp, lib, { ...tl, tasks }, opts)).toEqual([
      "grill: service assignment differs from this Cook's bindings",
      "finish: service assignment differs from this Cook's bindings",
    ]);
  });

  it("checks the chosen guest's own windows and checks them again after replanning", () => {
    const tl = schedule(exp, lib, opts);
    const changed = {
      stations,
      service: {
        places,
        people: {
          ...people,
          available: new Map([
            ["Ada", [[-600, 0]]],
            ["Ben", [[-120, -1]]],
          ] as const),
        },
      },
    };
    const issues = ["Ben: finish: needs the cook, but runs outside the availability windows"];
    const conflict = schedule(exp, lib, changed);
    expect(conflict.issues).toEqual(issues);
    expect(validateTimeline(exp, lib, conflict, opts)).toEqual([
      "finish: service assignment differs from this Cook's bindings",
    ]);
    expect(renderTimeline(conflict, exp, 1080)).toContain("Ben (unavailable)");
    expect(focusSteps(conflict, exp, lib).at(-1)?.text).toContain("Ben is unavailable.");
    expect(validateTimeline(exp, lib, tl, changed)).toEqual(issues);
    const replanned = replan(exp, lib, tl, { now: -600, done: [], running: [] }, changed);
    expect(replanned.issues).toEqual(issues);
    expect(replanned.tasks.at(-1)?.assignment).toEqual({ person: "Ben", unavailable: true });
    const unbound = replan(exp, lib, tl, { now: -600, done: [], running: [] });
    expect(unbound.issues).toContain("finish: no person assigned for role guest");
    expect(unbound.tasks.at(-1)).not.toHaveProperty("assignment");
  });
});

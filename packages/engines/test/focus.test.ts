import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentTypes,
  FORMAT,
  Implementation,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  productName,
  resolveEquipment,
  referenceLabels,
} from "../src/core/index.ts";
import { focusSteps, renderFocus, stepText } from "../src/render/index.ts";
import { type Task, type Timeline, clock, fmt, schedule, setting, stationDataOf } from "../src/schedule/index.ts";

const root = join(import.meta.dirname, "../../..");
const dir = join(root, "fixtures/recipes");
const reference = join(root, "packages/reference-data");

const bundles = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8"))));
const lib = buildLibrary(bundles);

const readReference = (file: string): unknown => parseStrictJson(readFileSync(join(reference, file), "utf8"));

const registry = buildEquipmentRegistry(EquipmentTypes.parse(readReference("equipment-types.json")).equipment_types);

const kitchen = resolveEquipment(
  EquipmentSnapshot.parse(readReference("kitchens/typical-us-apartment.json")),
  registry,
);

const stations = stationDataOf(readReference("stations.json"));
const lexicon = loadLexicon();

const labels = referenceLabels(lexicon, registry);
const format = {
  labels,
  clock: (at: number) => clock(at, 18 * 60),
  duration: fmt,
  setting,
};

const pasta = expand(lib, "spaghetti-carbonara-bacon");
const high = "batch:whipped-cream-electric-mixer/high";
const refrigerate = "Refrigerate this portion for up to 2 hr.";

function task(
  node: string,
  start: number,
  end: number,
  load: number,
  details: Pick<Task, "polls" | "additions" | "settings" | "stored"> = {},
): Task {
  return {
    node,
    kind: "step",
    start,
    end,
    load,
    resources: load > 0 ? ["cook"] : [],
    range: { min: end - start, max: end - start },
    ...details,
  };
}

function timeline(tasks: readonly Task[]): Timeline {
  return {
    mode: "jit",
    tasks,
    goals: { F: 0, S: 0, O: 0 },
    issues: [],
  };
}

describe("focusSteps (#36)", () => {
  it("takes out the soft portion and stores it before continuing with the rest", () => {
    const exp = expand(lib, "menu-fall-dinner");
    const tl = schedule(exp, lib);
    const steps = focusSteps(tl, exp, lib);
    const soft = steps.find((s) => s.node === high + "@soft")!;
    const stiff = steps.find((s) => s.node === high)!;
    expect(soft.text).toContain(
      "Take out 40% of the original batch of whipped cream at soft peaks for apple pie with whipped cream",
    );
    expect(soft.text).toContain("made from 12 tbsp before preparation");
    expect(soft.text).toContain(refrigerate);
    expect(stiff.text).toMatch(/^Continue with the rest\. .*beat on high to stiff peaks/);
    expect(stiff.text).toContain("for Perfect risotto");
    expect(stiff.text).toContain(refrigerate);
    expect(soft.end).toBe(stiff.start);
    expect(stiff.end - stiff.start).toBe(30);
  });

  it("keeps the measured withdrawal without assuming the portion waits in storage", () => {
    const exp = expand(lib, "menu-fall-dinner", { params: { guests: "10 {guest}" } });
    const tl = timeline([task(high + "@soft", -68, -30, 100), task(high, -30, 0, 100)]);
    const steps = focusSteps(tl, exp, lib);
    expect(steps[0]?.text).toContain("made from 20 tbsp before preparation");
    expect(steps[0]?.text).toContain("40% of the original batch");
    expect(steps[1]?.text).not.toContain("Take out");
    expect(renderFocus(steps, format)).not.toMatch(/fridge|refrigerate|2 h/i);
  });

  const cream = (id: string, peak: string, qty: string) => ({
    id,
    kind: "use",
    product: productId("whipped-cream"),
    state: { peak },
    qty,
    measured: "before",
    select: { implementation: "whipped-cream-electric-mixer" },
  });

  it("follows the soft portion through a child's open input to its scheduled draw", () => {
    const product = productId("rhubarb-fool");
    const child = Implementation.parse({
      id: "dish-consumer",
      produces: [{ port: "out", product }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        { id: "topping", kind: "input", product: productId("whipped-cream"), open: true },
        {
          id: "plate",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["topping"],
          text: "Fold {topping}.",
          time: { attention: "active", duration: "1 min" },
        },
      ],
      outputs: { out: { from: "plate" } },
    });
    const menu = Implementation.parse({
      id: "bound-consumer",
      produces: [{ port: "out", product }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        cream("soft", "soft", "1 [cup_us]"),
        cream("stiff", "stiff", "2 [cup_us]"),
        {
          id: "first",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["stiff"],
          text: "Fold {stiff}.",
          time: { attention: "active", duration: "5 min" },
        },
        {
          id: "dish",
          kind: "use",
          product,
          qty: "1",
          measured: "after",
          select: { implementation: child.id },
          bind: { topping: { from: "soft" } },
        },
        {
          id: "finish",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["first", "dish"],
          text: "Serve.",
          time: { attention: "active", duration: "1 min" },
        },
      ],
      outputs: { out: { from: "finish" } },
    });
    const library = buildLibrary([...bundles, { format: FORMAT, implementations: [menu, child] }]);
    const exp = expand(library, menu.id);
    const tl = schedule(exp, library);
    expect([...library.issues, ...exp.issues, ...tl.issues]).toEqual([]);
    const text = (steps: ReturnType<typeof focusSteps>) => steps.find((s) => s.node === high + "@soft")?.text;
    expect(text(focusSteps(tl, exp, library))).toContain(refrigerate);
    // The start is immediate. Only an addition via the binding needs storage.
    const producer = task(high + "@soft", -100, -60, 100, { stored: "fridge" });
    const consumer = task("dish/plate", -60, 0, 100, { additions: [{ from: "dish/topping", at: -45, cost: 15 }] });
    const nodes = exp.nodes.map((n) =>
      n.path === consumer.node ? { ...n, inputs: [{ from: "dish/topping", interject: { at: "15 s" } }] } : n,
    );
    const placed = timeline([producer, consumer]);
    expect(text(focusSteps(placed, { ...exp, nodes }, library))).toContain(refrigerate);
    const outputs = { ...exp.outputs, topping: "dish/topping" };
    expect(text(focusSteps(placed, { ...exp, nodes, outputs }, library))).toContain(
      "Refrigerate the part of this portion that must wait",
    );
    const cycle = nodes.map((n) => (n.path === "dish/topping" ? { ...n, inputs: [{ from: "dish/topping" }] } : n));
    expect(text(focusSteps(placed, { ...exp, nodes: cycle }, library))).not.toContain("Refrigerate");
  });

  it("stores only the stiff portion that waits, even though both portions come from one task", () => {
    const menu = Implementation.parse({
      id: "three-portions",
      produces: [{ port: "out", product: productId("rhubarb-fool") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        cream("soft", "soft", "1 [cup_us]"),
        cream("now", "stiff", "2 [cup_us]"),
        cream("later", "stiff", "1 [cup_us]"),
        {
          id: "first",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["now"],
          text: "Fold {now}.",
          time: { attention: "active", duration: "5 min" },
        },
        {
          id: "finish",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["first", "later", "soft"],
          text: "Finish.",
          time: { attention: "active", duration: "1 min" },
        },
      ],
      outputs: { out: { from: "finish" } },
    });
    const library = buildLibrary([...bundles, { format: FORMAT, implementations: [menu] }]);
    const exp = expand(library, menu.id);
    const tl = schedule(exp, library);
    expect([...library.issues, ...exp.issues, ...tl.issues]).toEqual([]);
    const stiff = tl.tasks.find((t) => t.node === high)!;
    expect(stiff.stored).toBe("fridge");
    expect(tl.tasks.find((t) => t.node === "first")?.start).toBe(stiff.end);
    expect(tl.tasks.find((t) => t.node === "finish")?.start).toBe(stiff.end + 300);
    const text = focusSteps(tl, exp, library).find((s) => s.node === high)!.text;
    expect(text).toContain("Take out 50% of the original batch");
    expect(text).toContain("Reserve all the remaining whipped cream at stiff peaks for three-portions. " + refrigerate);
    expect(text.match(/Refrigerate/g)).toHaveLength(1);
  });

  it.each([false, true])(
    "does not infer a wait for a served output (partial draw from the other portion: %s)",
    (partial) => {
      const product = productId("whipped-cream");
      const menu = Implementation.parse({
        id: "serve-one",
        produces: [
          { port: "now", product },
          { port: "dish", product: productId("rhubarb-fool") },
          ...(partial ? [{ port: "leftover", product }] : []),
        ],
        params: { n: { kind: "scale", default: "1" } },
        nodes: [
          cream("soft", "soft", "1 [cup_us]"),
          cream("now", "stiff", "2 [cup_us]"),
          cream("later", "stiff", "1 [cup_us]"),
          {
            id: "finish",
            kind: "op",
            technique: techniqueId("combine"),
            in: [partial ? { from: "later", qty: "1/2 [cup_us]" } : "later", "soft"],
            text: "Finish.",
            time: { attention: "active", duration: "1 min" },
          },
        ],
        outputs: {
          now: { from: "now" },
          dish: { from: "finish" },
          ...(partial ? { leftover: { from: "later" } } : {}),
        },
      });
      const library = buildLibrary([...bundles, { format: FORMAT, implementations: [menu] }]);
      const exp = expand(library, menu.id);
      const tl = schedule(exp, library, { serveBy: { now: -360 } });
      expect([...library.issues, ...exp.issues, ...tl.issues]).toEqual([]);
      expect(tl.tasks.find((t) => t.node === high)).toMatchObject({ end: -360, stored: "fridge" });
      expect(tl.tasks.find((t) => t.node === "finish")?.start).toBe(-60);
      const text = focusSteps(tl, exp, library).find((s) => s.node === high)!.text;
      expect(text).toContain("Take out 50% of the original batch");
      expect(text.match(/Refrigerate/g)).toHaveLength(1);
      expect(text).toContain("all the remaining whipped cream");
      expect(text.indexOf("Refrigerate")).toBeGreaterThan(text.indexOf("all the remaining whipped cream"));
      expect(text).toContain(partial ? "Refrigerate the part of this portion that must wait" : refrigerate);
      if (partial) expect(text).not.toContain("Reserve all");
    },
  );

  it("does not assume a missing consumer waits just because the producer has a storage condition", () => {
    const exp = expand(lib, "menu-fall-dinner");
    const producer = task(high + "@soft", -158, -120, 100, { stored: "fridge" });
    const [soft] = focusSteps(timeline([producer]), exp, lib);
    expect(soft?.text).toContain("Take out 40%");
    expect(soft?.text).not.toContain("Refrigerate");
  });

  function addedCream(max: string, interject: object, enter = false) {
    const changed = structuredClone(bundles);
    const mixer = changed.flatMap((b) => b.implementations).find((i) => i.id === "whipped-cream-electric-mixer");
    const beat = mixer?.nodes.find((n) => n.id === "high");
    if (beat?.kind !== "op") throw new Error("Missing high step");
    beat.storage = [
      { max },
      {
        condition: "fridge",
        max: "2 h",
        ...(enter
          ? {
              enter: {
                technique: techniqueId("cool"),
                text: "Cool before refrigerating.",
                time: { attention: "passive", duration: "30 s" },
              },
            }
          : {}),
      },
    ];
    const menu = Implementation.parse({
      id: "added-cream",
      produces: [{ port: "out", product: productId("rhubarb-fool") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        cream("soft", "soft", "1 [cup_us]"),
        cream("stiff", "stiff", "1 [cup_us]"),
        {
          id: "finish",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["stiff", { from: "soft", interject }],
          text: "Finish.",
          time: { attention: "passive", duration: "3 min" },
        },
      ],
      outputs: { out: { from: "finish" } },
    });
    const library = buildLibrary([...changed.map((b) => Bundle.parse(b)), { format: FORMAT, implementations: [menu] }]);
    const exp = expand(library, menu.id);
    const tl = schedule(exp, library);
    expect([...library.issues, ...exp.issues, ...tl.issues]).toEqual([]);
    expect(tl.tasks.find((t) => t.node === high + "@soft")).toMatchObject({ end: -210, stored: "fridge" });
    const finish = tl.tasks.find((t) => t.node === "finish")!;
    const steps = (consumer = finish) =>
      focusSteps(timeline(tl.tasks.map((t) => (t === finish ? consumer : t))), exp, library);
    const text = (consumer = finish) => steps(consumer).find((s) => s.node === high + "@soft")!.text;
    return { finish, steps, text };
  }

  it("stores just the later draws of a repeated addition", () => {
    const { finish, text } = addedCream("2 min", { every: "1 min" });
    // The first draw is direct. The next two are past the as-made limit at -90.
    expect(finish.additions?.map((a) => a.at)).toEqual([-120, -60, -15]);
    const advice = "Refrigerate the part of this portion that must wait for up to 2 hr.";
    expect(text()).toContain(advice);
    expect(text({ ...finish, additions: finish.additions!.slice(1) })).toContain(advice);
    expect(text({ ...finish, additions: finish.additions!.slice(0, 1) })).not.toContain("Refrigerate");
  });

  it.each([{ at: "3 min" }, { at: "100 %" }, { before: "end", for: "5 s" }])(
    "uses the food draw for %o even when the cook starts before the limit",
    (interject) => {
      const { finish, text, steps } = addedCream("200 s", interject);
      // The cook starts at -15, the as-made limit is -10, and the food enters at -5 or 0.
      expect(finish.additions).toEqual([{ from: "soft", at: -15, cost: 15 }]);
      expect(steps().find((s) => s.node === "finish")?.interjections[0]?.at).toBe(-15);
      expect(text()).toContain(refrigerate);
    },
  );

  it("keeps a percentage draw on the planned duration when a step stretches", () => {
    const { finish, text } = addedCream("200 s", { at: "100 %" });
    expect(text({ ...finish, end: 60, additions: [{ from: "soft", at: 0, cost: 15 }] })).toContain(refrigerate);
  });

  it("respects a written storage step before refrigeration", () => {
    const { text } = addedCream("2 min", { at: "2 min" }, true);
    expect(text()).toContain("Cool before refrigerating.");
    expect(text()).toContain("2 hr");
    expect(text()).not.toContain("Refrigerate this portion");
  });

  it("allows a direct draw at the as-made limit and stores an addition after it", () => {
    const exp = expand(lib, "menu-fall-dinner");
    const producer = task(high + "@soft", -158, -120, 100, { stored: "fridge" });
    // The dessert step starts at the 60-second limit. An addition at 15 seconds draws later.
    const plate = task("plate_dessert", -60, 0, 100, { additions: [{ from: "cream", at: -45, cost: 15 }] });
    const instruction = (when: "start" | "later" | "both" | "incomplete") => {
      const nodes = exp.nodes.map((n) => {
        if (n.path === producer.node && n.node.kind === "op") {
          const storage = [{ max: "1 min" }, { condition: "fridge", max: "2 h" }];
          return { ...n, node: { ...n.node, storage } };
        }
        if (n.path !== plate.node || when === "start") return n;
        const inputs = n.inputs.filter((e) => when === "both" || e.from !== "cream");
        if (when === "incomplete") inputs.push({ from: "cream", interject: { at: "45 s" } });
        return { ...n, inputs: [...inputs, { from: "cream", interject: { at: "15 s" } }] };
      });
      const consumer = when === "start" ? task(plate.node, plate.start, plate.end, 100) : plate;
      return focusSteps(timeline([producer, consumer]), { ...exp, nodes }, lib)[0]?.text;
    };
    expect(instruction("start")).not.toContain("Refrigerate");
    expect(instruction("later")).toContain(refrigerate);
    expect(instruction("both")).toContain("Refrigerate the part of this portion that must wait for up to 2 hr.");
    expect(instruction("incomplete")).toContain("Refrigerate the part of this portion that must wait for up to 2 hr.");
  });

  it.each([
    ["0 s", "0 sec"],
    ["5 s", "5 sec"],
    ["30 s", "30 sec"],
  ])("checks a %s parent hold against the scheduled wait before advising storage", (max, shown) => {
    const menu = Implementation.parse({
      id: "two-creams",
      produces: [{ port: "out", product: productId("whipped-cream") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        { ...cream("soft", "soft", "1/2 [cup_us]"), hold: { condition: "fridge", max } },
        cream("stiff", "stiff", "1/2 [cup_us]"),
        {
          id: "serve",
          kind: "op",
          technique: techniqueId("combine"),
          in: ["soft", "stiff"],
          text: "Serve.",
          time: { attention: "active", duration: "1 min" },
        },
      ],
      outputs: { out: { from: "serve" } },
    });
    const library = buildLibrary([...bundles, { format: FORMAT, implementations: [menu] }]);
    const exp = expand(library, menu.id);
    const tl = schedule(exp, library);
    expect([...library.issues, ...exp.issues, ...tl.issues]).toEqual([]);
    const soft = tl.tasks.find((t) => t.node === high + "@soft")!;
    expect(soft.stored).toBe("fridge");
    expect(tl.tasks.find((t) => t.node === "serve")?.start).toBe(soft.end + 30);
    const text = focusSteps(tl, exp, library).find((s) => s.node === soft.node)!.text;
    expect(text).toContain("Take out 50%");
    if (max === "30 s") {
      expect(text).toContain("Refrigerate this portion for up to 30 sec.");
    } else {
      expect(text).toContain(
        `The scheduled wait of 30 sec for this portion exceeds the storage limit of ${shown} (fridge).`,
      );
      expect(text).not.toContain("Refrigerate");
    }
  });

  it.each([
    ["45 min", "45 min"],
    ["1 h + 15 min", "1¼ hr"],
    ["1/10 h", "6 min"],
    ["1 h + 5 min", "65 min"],
  ])("respects the parent's %s hold and does not invent a limit for another condition", (max, shown) => {
    const exp = expand(lib, "menu-fall-dinner");
    const nodes = exp.nodes.map((n) => {
      if (n.path === "cream" && n.node.kind === "use") {
        return { ...n, node: { ...n.node, hold: { max } } };
      }
      if (n.path === high && n.node.kind === "op") {
        return { ...n, node: { ...n.node, storage: [{ condition: "fridge, covered" }] } };
      }
      return n;
    });
    const tl = timeline([
      task(high + "@soft", -188, -150, 100, { stored: "fridge" }),
      task(high, -150, -120, 100, { stored: "fridge, covered" }),
      task("main/fold", -90, -60, 100),
      task("plate_dessert", -60, 0, 100),
    ]);
    const [soft, stiff] = focusSteps(tl, { ...exp, nodes }, lib);
    expect(soft?.text).toContain(`Refrigerate this portion for up to ${shown}.`);
    expect(stiff?.text).toContain("Store this portion (fridge, covered).");
    expect(stiff?.text).not.toContain("up to");
  });

  it.each([
    ["2 h", "1-5/2 h", "Refrigerate this portion."],
    ["1-5/2 h", "2 h", "Refrigerate this portion."],
    ["1/10 h", "2 h", "Refrigerate this portion for up to 6 min."],
  ])("does not round up a storage limit of %s with a %s hold", (max, hold, advice) => {
    const exp = expand(lib, "menu-fall-dinner");
    const nodes = exp.nodes.map((n) => {
      if (n.path === "cream" && n.node.kind === "use") return { ...n, node: { ...n.node, hold: { max: hold } } };
      if (n.path === high + "@soft" && n.node.kind === "op")
        return { ...n, node: { ...n.node, storage: [{ condition: "fridge", max }] } };
      return n;
    });
    const producer = task(high + "@soft", -158, -120, 100, { stored: "fridge" });
    const [soft] = focusSteps(timeline([producer, task("plate_dessert", -60, 0, 100)]), { ...exp, nodes }, lib);
    expect(soft?.text.endsWith(advice)).toBe(true);
  });

  it.each([
    ["5 d", "Refrigerate this portion."],
    ["1 d", "Refrigerate this portion for up to 1 day."],
  ])("shows a %s parent hold only when it tightens the imputed fridge limit", (max, advice) => {
    const exp = expand(lib, "menu-fall-dinner");
    const nodes = exp.nodes.map((n) => {
      if (n.path === "cream" && n.node.kind === "use") return { ...n, node: { ...n.node, hold: { max } } };
      if (n.path === high + "@soft" && n.node.kind === "op")
        return { ...n, node: { ...n.node, storage: [{ condition: "fridge" }] } };
      return n;
    });
    const producer = task(high + "@soft", -158, -120, 100, { stored: "fridge" });
    const [soft] = focusSteps(timeline([producer, task("plate_dessert", -60, 0, 100)]), { ...exp, nodes }, lib);
    expect(soft?.text).toContain(advice);
    expect(soft?.text).not.toMatch(/3 days|5 days/);
  });

  it.each(["menu-fall-dinner", "spaghetti-carbonara-bacon"])("shows the complete focus sequence for %s", (id) => {
    const exp = expand(lib, id);
    const tl = schedule(exp, lib, {
      mode: "jit",
      equipment: { kitchen, registry },
      lexicon,
      stations,
    });

    const steps = focusSteps(tl, exp, lib, labels);

    expect(steps.length).toBeGreaterThan(0);
    expect(steps.map((s) => s.node)).toEqual(tl.tasks.map((t) => t.node));
    expect(steps.map((s) => [s.start, s.end])).toEqual(tl.tasks.map((t) => [t.start, t.end]));

    const nodes = new Map(exp.nodes.map((n) => [n.path, n]));
    for (const step of steps) {
      const n = nodes.get(step.node);
      if (n?.node.kind !== "op" || step.kind !== "step") continue;
      const source = stepText(n, exp, lib);
      // Withdrawals belong to the step that makes the portion. Keep each source instruction verbatim.
      if (step.node === high + "@soft") {
        expect(step.text).toBe(
          `${source} Take out 40% of the original batch of whipped cream at soft peaks for apple pie with whipped cream (the share made from 12 tbsp before preparation). ${refrigerate}`,
        );
      } else if (step.node === high) {
        expect(step.text).toBe(
          `${source} Reserve all the remaining whipped cream at stiff peaks for Perfect risotto. ${refrigerate}`,
        );
      } else expect(step.text).toBe(source);
    }

    expect(renderFocus(steps, format)).toMatchSnapshot();
  });

  it("starts a passive timer for the placed duration, even when the range is open-ended", () => {
    const passive: Task = {
      ...task("rest", -900, -300, 0),
      range: { min: 120 },
    };

    const steps = focusSteps(timeline([passive]), pasta, lib, labels);

    expect(steps).toMatchObject([
      {
        node: "rest",
        timers: [{ duration: 600, label: expect.any(String) }],
        reminders: [],
      },
    ]);
    expect(steps[0]?.timers[0]?.label.length).toBeGreaterThan(0);
  });

  it("does not start a timer for active work or a zero-duration task", () => {
    const tl = timeline([task("prepare", -300, -120, 100), task("instant", -120, -120, 0)]);

    expect(focusSteps(tl, pasta, lib, labels).map((s) => s.timers)).toEqual([[], []]);
  });

  it("uses the scheduler's actual poll times, including checks moved to avoid collisions", () => {
    const tl = timeline([task("simmer", -600, 0, 10, { polls: [-480, -337, -120] })]);

    const [step] = focusSteps(tl, pasta, lib, labels);

    expect(step?.timers).toEqual([]);
    expect(step?.reminders.map((r) => r.at)).toEqual([-480, -337, -120]);
    expect(step?.reminders.map((r) => r.label)).toEqual([
      expect.stringMatching(/^Check /),
      expect.stringMatching(/^Check /),
      expect.stringMatching(/^Check /),
    ]);
  });

  it("does not invent polling times for an intermittent task without scheduled checks", () => {
    const tl = timeline([task("watch", -300, 0, 15)]);
    const [step] = focusSteps(tl, pasta, lib, labels);

    expect(step?.reminders).toEqual([]);
    expect(step?.timers).toEqual([]);
  });

  it("shows running work and excludes tasks ending exactly when the current step starts", () => {
    const tl = timeline([
      task("finished", -900, -300, 0),
      task("running", -600, -60, 0),
      task("current", -300, -180, 100),
      task("later", -120, 0, 100),
    ]);

    const steps = focusSteps(tl, pasta, lib, labels);
    const current = steps.find((s) => s.node === "current");

    expect(current?.meanwhile).toEqual([{ node: "running", label: expect.any(String), end: -60 }]);
  });

  it("shows simultaneous starts to each other without listing a step as its own parallel work", () => {
    const tl = timeline([task("short", -600, -300, 0), task("long", -600, 0, 0)]);

    const steps = focusSteps(tl, pasta, lib, labels);

    expect(steps.map((s) => s.meanwhile.map((m) => m.node))).toEqual([["long"], ["short"]]);
  });

  it("keeps an addition's source, scheduled time and cost alongside the running timer", () => {
    const tl = timeline([
      task("cook", -600, 0, 0, {
        additions: [
          { from: "prepared.port", at: -360, cost: 15 },
          { from: "reserved.port", at: -90, cost: 20 },
        ],
      }),
    ]);

    const [step] = focusSteps(tl, pasta, lib, labels);

    expect(step?.timers).toMatchObject([{ duration: 600 }]);
    expect(step?.interjections).toEqual([
      {
        from: "prepared.port",
        at: -360,
        cost: 15,
        text: expect.stringContaining("prepared.port"),
      },
      {
        from: "reserved.port",
        at: -90,
        cost: 20,
        text: expect.stringContaining("reserved.port"),
      },
    ]);
  });

  it("names an added ingredient using its resolved Product", () => {
    const source = pasta.nodes.find((n) => n.node.kind === "input" && n.product !== undefined);
    if (!source?.product) throw new Error("Expected a pasta ingredient");

    const tl = timeline([
      task("cook", -300, 0, 0, {
        additions: [{ from: source.path, at: -60, cost: 15 }],
      }),
    ]);

    const [step] = focusSteps(tl, pasta, lib, labels);

    expect(step?.interjections[0]?.text).toContain(productName(lib, source.product));
  });

  it("uses the expanded instruction at the cook's chosen scale", () => {
    const op = pasta.nodes.find((n) => n.node.kind === "op");
    if (!op) throw new Error("Expected a pasta operation");

    const tl = timeline([task(op.path, -120, 0, 100)]);
    const [step] = focusSteps(tl, pasta, lib, labels);

    expect(step?.text).toBe(stepText(op, pasta, lib));
    expect(step?.kind).toBe("step");
  });

  it("keeps scheduler-added work and its equipment settings without requiring a recipe node", () => {
    const preheat: Task = {
      ...task(`preheat@${equipmentId("oven")}`, -900, -300, 0, {
        settings: { [equipmentId("oven")]: "375 [degF]" },
      }),
      kind: "preheat",
      target: equipmentId("oven"),
      resources: [equipmentId("oven")],
    };

    const steps = focusSteps(timeline([preheat]), pasta, lib, labels);

    expect(steps).toMatchObject([
      {
        node: `preheat@${equipmentId("oven")}`,
        kind: "preheat",
        resources: [equipmentId("oven")],
        settings: { [equipmentId("oven")]: "375 [degF]" },
        timers: [{ duration: 600 }],
      },
    ]);
  });

  it("describes scheduled work from its action even with opaque event IDs", () => {
    const move: Task = { ...task("walk-17", -60, -30, 100), kind: "move", target: "stove" };
    const storage: Task = {
      ...task("keep-9", -30, 0, 100),
      kind: "storage",
      phase: "enter",
      source: "reserve_marinade",
    };
    expect(focusSteps(timeline([move, storage]), pasta, lib).map((step) => step.text)).toEqual([
      "move stove",
      "Put the food from reserve marinade into storage.",
    ]);
  });

  it("returns an empty sequence for an empty timeline", () => {
    expect(focusSteps(timeline([]), pasta, lib, labels)).toEqual([]);
  });

  it("leaves the timeline unchanged and produces the same sequence on repeated calls", () => {
    const tl = timeline([
      task("rest", -600, 0, 0),
      task("check", -300, -60, 10, {
        polls: [-240, -120],
        additions: [{ from: "source.port", at: -180, cost: 15 }],
      }),
    ]);
    const before = structuredClone(tl);

    const first = focusSteps(tl, pasta, lib, labels);
    const second = focusSteps(tl, pasta, lib, labels);

    expect(first).toEqual(second);
    expect(tl).toEqual(before);
  });
});

describe("renderFocus (#36)", () => {
  it("prints the deadline, timer, parallel work and prompts in chronological order", () => {
    const tl = timeline([
      task("rest", -900, 0, 0),
      task("simmer", -600, -60, 10, {
        polls: [-480, -120],
        additions: [{ from: "reserved.port", at: -300, cost: 15 }],
      }),
    ]);

    const text = renderFocus(focusSteps(tl, pasta, lib, labels), format);

    expect(text).toContain("serve by 18:00");
    expect(text).toContain("17:45");
    expect(text).toContain(`Start timer: ${fmt(900)}`);
    expect(text).toContain("Meanwhile:");
    expect(text).toContain("until 18:00");
    expect(text).toContain("Check ");
    expect(text).toContain("Add reserved.port");
    expect(text).toContain(fmt(15));

    const firstCheck = text.indexOf("17:52");
    const addition = text.indexOf("17:55");
    const secondCheck = text.indexOf("17:58");

    expect(firstCheck).toBeGreaterThan(-1);
    expect(addition).toBeGreaterThan(firstCheck);
    expect(secondCheck).toBeGreaterThan(addition);
  });

  it("uses the supplied serving deadline and preserves previous-day clock labels", () => {
    const tl = timeline([task("overnight", -7200, 0, 0)]);
    const text = renderFocus(focusSteps(tl, pasta, lib, labels), {
      ...format,
      clock: (at) => clock(at, 60),
    });

    expect(text).toContain("serve by 01:00");
    expect(text).toContain("23:00 (1 day before)");
  });

  it("uses the scheduler's equipment-setting formatter", () => {
    const preheat: Task = {
      ...task(`preheat@${equipmentId("oven")}`, -600, 0, 0, {
        settings: { [equipmentId("oven")]: "375 [degF]" },
      }),
      kind: "preheat",
      target: equipmentId("oven"),
      resources: [equipmentId("oven")],
    };

    const text = renderFocus(focusSteps(timeline([preheat]), pasta, lib, labels), format);

    expect(text).toContain(`oven @ ${setting("375 [degF]")}`);
    expect(text).toContain("(inferred)");
  });
});

it("places the carbonara mixing bowls at the counter between the stove and the sink", () => {
  // Both slots used the mixing-bowl alias. Their canonical bowl type now matches
  // the station data, so the cook needs both 30-second moves.
  const bowl = registry.byName.get("mixing-bowl")!;
  const slots = lib.implementations.get(pasta.root)?.equipment;
  expect(slots).toMatchObject({ fat_bowl: { type: bowl.id }, sauce_bowl: { type: bowl.id } });
  const tl = schedule(pasta, lib, { equipment: { kitchen, registry }, lexicon, stations });
  const moves = tl.tasks.filter((t) => t.kind === "move");
  expect(moves.map((t) => [t.node, t.end - t.start])).toEqual([
    ["move@stove", 30],
    ["move@counter", 30],
    ["move@sink", 30],
  ]);
  expect(moves[1]?.end).toBe(tl.tasks.find((t) => t.node === "strain_bacon")?.start);
  expect(moves[2]?.end).toBe(tl.tasks.find((t) => t.node === "drain")?.start);
});

import { productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { type Library, buildLibrary, expand } from "../src/core/index.ts";
import { focusSteps, renderPrint, stepText } from "../src/render/index.ts";
import { combineCooks, schedule } from "../src/schedule/index.ts";

const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const bundles = readdirSync(fixtures)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(fixtures, f), "utf8"))));
const lib = buildLibrary(bundles);
const CREAM = "batch:whipped-cream-electric-mixer";

const seconds = (l: Library, id: string) =>
  Object.fromEntries(schedule(expand(l, id), l).tasks.map((t) => [t.node, { dur: t.end - t.start, range: t.range }]));

describe("schedule: a split batch's continuing step (#340)", () => {
  it("menu.json: the cream goes on from soft to stiff in the difference between the two times", () => {
    const tasks = seconds(lib, "menu-fall-dinner");
    // Soft is 30-45 s; stiff is 45-90 s from medium.
    expect(tasks[`${CREAM}/high@soft`]).toMatchObject({ dur: 38, range: { min: 30, max: 45 } });
    expect(tasks[`${CREAM}/high`]).toMatchObject({ dur: 30, range: { min: 15, max: 45 } });
  });

  it("recognizes an ingredient named through earlier preparation steps in a continuation", () => {
    const changed = structuredClone(bundles);
    const mixer = changed.flatMap((b) => b.implementations).find((i) => i.id === "whipped-cream-electric-mixer");
    const prep = changed.flatMap((b) => b.implementations).find((i) => i.id === "whipped-cream-pourable")!;
    if (!mixer) throw new Error("Missing mixer");
    mixer.nodes = [...prep.nodes, ...mixer.nodes.filter((n) => n.id !== "medium")];
    const high = mixer.nodes.find((n) => n.id === "high");
    if (high?.kind !== "op") throw new Error("Missing high step");
    high.in = ["medium"];
    high.text = "Beat {cream} to {peak} peaks.";
    const library = buildLibrary(changed.map((b) => Bundle.parse(b)));
    const exp = expand(library, "menu-fall-dinner");
    expect([...library.issues, ...exp.issues]).toEqual([]);
    const text = renderPrint(exp, library);
    expect(text).toContain("Beat 1⅞ cups heavy cream to soft peaks.");
    expect(text).toContain("Beat the rest of the heavy cream to stiff peaks.");
    expect(text).not.toContain("Beat 1⅞ cups heavy cream to stiff peaks.");
    const focus = focusSteps(schedule(exp, library), exp, library);
    expect(focus.find((s) => s.node === CREAM + "/high")?.text).toMatch(
      /^Beat the rest of the heavy cream to stiff peaks\./,
    );
    // A mixed batch gives no separate remainder for the cream.
    const low = mixer.nodes.find((n) => n.id === "low");
    if (low?.kind !== "op" || !low.in) throw new Error("Missing low step");
    mixer.nodes.unshift({ id: "sugar", kind: "input", product: productId("sugar"), qty: "1 g" });
    low.in.push("sugar");
    const mixed = buildLibrary(changed.map((b) => Bundle.parse(b)));
    const dessert = expand(mixed, "menu-fall-dinner");
    expect([...mixed.issues, ...dessert.issues]).toEqual([]);
    expect(renderPrint(dessert, mixed)).toContain("Continue with the rest. Beat heavy cream to stiff peaks.");
  });

  it("leaves an ordinary remainder outside a shared batch alone", () => {
    const exp = expand(lib, "whipped-cream-electric-mixer");
    const high = exp.nodes.find((n) => n.path === "high")!;
    const ordinary = { ...high, inputs: [{ from: "medium", qty: "remainder" as const }] };
    expect(stepText(ordinary, exp, lib)).toBe(stepText(high, exp, lib));
  });

  it("each later share counts from the last state reached, per amount, and never below zero", () => {
    const whipped = Implementation.parse({
      id: "whisked",
      produces: [{ port: "out", product: productId("whipped-cream"), state: { peak: "$peak" } }],
      params: {
        peak: { kind: "state", of: `${productId("whipped-cream")}.peak`, default: "soft" },
        cream: { kind: "quantity", default: "1 [cup_us]" },
      },
      nodes: [
        { id: "cream", kind: "input", product: productId("heavy-cream"), qty: "$cream" },
        {
          id: "whisk",
          kind: "op",
          technique: techniqueId("whip"),
          in: [{ from: "cream", timing: true }],
          text: "Whisk {cream} to {peak}.",
          time: {
            attention: "active",
            duration: { by: "peak", per: "1 [cup_us]", pourable: "2 min", soft: "2 min", stiff: "5 min" },
          },
        },
      ],
      outputs: { out: { from: "whisk" } },
    });
    const use = (id: string, peak: string) => ({
      id,
      kind: "use",
      product: productId("whipped-cream"),
      state: { peak },
      qty: "1 [cup_us]",
      measured: "before",
      select: { implementation: "whisked" },
    });
    const three = Implementation.parse({
      id: "three-creams",
      produces: [{ port: "out", product: productId("whipped-cream") }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        use("p", "pourable"),
        use("s", "soft"),
        use("t", "stiff"),
        { id: "mix", kind: "op", technique: techniqueId("combine"), in: ["p", "s", "t"], text: "Serve." },
      ],
      outputs: { out: { from: "mix" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/2.0", implementations: [whipped, three] }]);
    const tasks = seconds(l, "three-creams");
    const M = "batch:whisked";
    // Three cups are whisked to pourable; soft takes no longer; the last cup alone goes on to stiff.
    expect(tasks[`${M}/whisk@pourable`]?.dur).toBe(360);
    expect(tasks[`${M}/whisk@soft`]?.dur).toBe(0);
    expect(tasks[`${M}/whisk`]?.dur).toBe(180);

    // The later copies draw a remainder, even though the template still names the original input.
    const exp = expand(l, "three-creams");
    const combined = combineCooks([{ name: "party", expansion: exp }]);
    const final = schedule(combined.expansion, l).tasks.find((t) => t.node === "party/" + M + "/whisk")!;
    expect(final.end - final.start).toBe(180);
    const steps = exp.nodes.filter((n) => n.node.id === "whisk");
    expect(steps.map((n) => stepText(n, exp, l))).toEqual([
      "Whisk 3 cups heavy cream to pourable.",
      "Whisk the rest of the heavy cream to soft.",
      "Whisk the rest of the heavy cream to stiff.",
    ]);
    const text = renderPrint(exp, l);
    expect(text).toContain("Whisk the rest of the heavy cream to soft. [0 min per 1 cup; active]");
    expect(text).toContain("Whisk the rest of the heavy cream to stiff. [3 min per 1 cup; active]");
    const focus = focusSteps(schedule(exp, l), exp, l);
    expect(focus.filter((s) => s.text.includes("Whisk 3 cups"))).toHaveLength(1);
    expect(focus.find((s) => s.node === M + "/whisk")?.text).toContain("Whisk the rest of the heavy cream to stiff.");
  });
});

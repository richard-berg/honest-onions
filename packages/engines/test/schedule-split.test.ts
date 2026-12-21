import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, Implementation, parseStrictJson } from "@honestonions/recipe-schema";
import { type Library, buildLibrary, expand } from "../src/core/index.ts";
import { schedule } from "../src/schedule/index.ts";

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

  it("each later share counts from the last state reached, per amount, and never below zero", () => {
    const whipped = Implementation.parse({
      id: "whisked",
      produces: [{ port: "out", product: "whipped-cream", state: { peak: "$peak" } }],
      params: {
        peak: { kind: "state", of: "whipped-cream.peak", default: "soft" },
        cream: { kind: "quantity", default: "1 [cup_us]" },
      },
      nodes: [
        { id: "cream", kind: "input", product: "heavy-cream", qty: "$cream" },
        {
          id: "whisk",
          kind: "op",
          technique: "whip",
          in: ["cream"],
          text: "Whisk to {peak}.",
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
      product: "whipped-cream",
      state: { peak },
      qty: "1 [cup_us]",
      measured: "before",
      select: { implementation: "whisked" },
    });
    const three = Implementation.parse({
      id: "three-creams",
      produces: [{ port: "out", product: "whipped-cream" }],
      params: { n: { kind: "scale", default: "1" } },
      nodes: [
        use("p", "pourable"),
        use("s", "soft"),
        use("t", "stiff"),
        { id: "mix", kind: "op", technique: "combine", in: ["p", "s", "t"], text: "Serve." },
      ],
      outputs: { out: { from: "mix" } },
    });
    const l = buildLibrary([...bundles, { format: "recipe-graph/0-draft", implementations: [whipped, three] }]);
    const tasks = seconds(l, "three-creams");
    const M = "batch:whisked";
    // Three cups are whisked to pourable; soft takes no longer; the last cup alone goes on to stiff.
    expect(tasks[`${M}/whisk@pourable`]?.dur).toBe(360);
    expect(tasks[`${M}/whisk@soft`]?.dur).toBe(0);
    expect(tasks[`${M}/whisk`]?.dur).toBe(180);
  });
});

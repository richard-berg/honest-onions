import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, type OpNode, type Placement, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, dependencies, expand, graphIssues } from "../src/core/index.ts";
import { renderExpansion, renderImplementation } from "../src/render/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);
const guava = lib.implementations.get("guava-alinea")!;
const spoon = guava.nodes.find((n): n is OpNode => n.kind === "op" && n.id === "spoon_on")!;
const placed = (placements: Placement[]) => ({
  ...guava,
  params: { ...guava.params },
  nodes: guava.nodes.map((n) => (n === spoon ? { ...spoon, placements } : n)),
});

describe("guava bowl placement", () => {
  it("keeps the prose and distinguishes the two portions drawn from the same powder", () => {
    const exp = expand(lib, guava.id, { params: { servings: "4 {serving}" } });
    expect(exp.issues).toEqual([]);
    for (const text of [renderImplementation(guava, lib), renderExpansion(exp, lib)]) {
      expect(text).toContain("a basil flower on its upper corner");
      expect(text).toContain("Plating — plaque atop powder at 10 o'clock in bowls.");
      expect(text).toContain("Plating — sponge at 7 o'clock in bowls.");
      expect(text).toContain("Plating — spoons atop powder at 4 o'clock in bowls.");
    }
  });

  it("keeps occurrence ids local and adds no dependencies or extra draws", () => {
    const placements: Placement[] = [
      { id: "first", subject: { from: "powder" }, at: { vessel: "bowls", position: "center" } },
      { id: "second", subject: { from: "powder" }, at: { vessel: "bowls", position: "perimeter" } },
      { id: "spoon", subject: { slot: "spoons" }, at: { relation: "beside", target: "second" } },
      { id: "piece", subject: { from: "brie" }, at: { relation: "underneath", target: "first" } },
    ];
    const impl = placed(placements);
    expect(graphIssues(impl)).toEqual([]);
    expect(dependencies({ ...spoon, placements })).toEqual(dependencies({ ...spoon, placements: undefined }));
    const text = renderImplementation(impl, lib);
    expect(text).toContain("spoons beside powder at the perimeter in bowls");
    expect(text).toContain("brie underneath powder at the center in bowls");
  });

  const powder: Placement = { id: "portion", subject: { from: "powder" } };
  const atop = (target: string): Placement => ({
    id: "spoon",
    subject: { slot: "spoons" },
    at: { relation: "atop", target },
  });
  it.each<[Placement[], string]>([
    [[powder, powder], "duplicate placement portion"],
    [[{ ...powder, subject: { from: "plaque" } }], "placement portion: plaque is not an input of this op"],
    [[{ ...powder, subject: { from: "powder.other" } }], "placement portion: powder.other is not an input of this op"],
    [[{ ...powder, subject: { slot: "brush" } }], "placement portion: this op does not use slot brush"],
    [
      [{ ...powder, at: { vessel: "plates", position: "center" } }],
      "placement portion: this op does not use vessel plates",
    ],
    [[atop("powder_10")], "placement spoon: powder_10 is not an earlier placement in this op"],
    [[atop("spoon")], "placement spoon: spoon is not an earlier placement in this op"],
    [[atop("portion"), powder], "placement spoon: portion is not an earlier placement in this op"],
  ])("rejects invalid references %j", (placements, issue) => {
    expect(graphIssues(placed(placements))).toEqual([`guava-alinea/spoon_on: ${issue}`]);
  });

  it.each(["first", "second"])("identifies the %s spoon through its own powder portion", (which) => {
    const impl = placed([
      { id: "ten", subject: { from: "powder" }, at: { vessel: "bowls", position: 10 } },
      { id: "four", subject: { from: "powder" }, at: { vessel: "bowls", position: 4 } },
      { ...atop("ten"), id: "first" },
      { ...atop("four"), id: "second" },
      { id: "garnish", subject: { from: "flowers" }, at: { relation: "atop", target: which } },
    ]);
    const position = which === "first" ? 10 : 4;
    expect(renderImplementation(impl, lib)).toContain(`flowers atop spoons atop powder at ${position} o'clock`);
  });

  it("omits a relationship when the target ingredient is omitted", () => {
    const impl = placed([{ ...powder, subject: { from: "flowers" } }, atop("portion")]);
    impl.nodes = impl.nodes.map((n) =>
      n.id === "flowers" && n.kind === "input"
        ? {
            id: n.id,
            kind: "choice",
            default: "omit",
            options: { omit: { inline: [], result: { absent: true } }, include: { product: n.product, qty: n.qty } },
          }
        : n,
    );
    const custom = { ...lib, implementations: new Map(lib.implementations).set(impl.id, impl) };
    expect(renderImplementation(impl, custom)).toContain("spoons atop flowers");
    expect(renderExpansion(expand(custom, impl.id), custom)).not.toContain("spoons atop flowers");
  });
});

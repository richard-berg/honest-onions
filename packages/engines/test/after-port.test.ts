// Target: packages/engines/test/after-port.test.ts
import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Bundle, FORMAT, Implementation } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { schedule, validateTimeline } from "../src/schedule/index.ts";

// #489: an order written on a use, or on a dropped step, holds when what it resolves to is a named port.

const op = (id: string, extra: object = {}) => ({
  id,
  kind: "op",
  technique: techniqueId("simmer"),
  text: id,
  ...extra,
});
const timed = (duration: string) => ({ time: { attention: "passive", duration } });
const recipe = (id: string, nodes: unknown[], from: string) =>
  Implementation.parse({
    id,
    produces: [{ port: "out", product: productId("water") }],
    params: { batch: { kind: "scale", default: "100 g" } },
    nodes,
    outputs: { out: { from } },
  });
const library = (...implementations: Implementation[]) =>
  buildLibrary([
    Bundle.parse({
      format: FORMAT,
      products: [{ id: productId("water"), slug: "water", name: "water" }],
      implementations,
    }),
  ]);

describe("order edges and named output ports", () => {
  it("makes a step wait for a sub-recipe whose output is a named port", () => {
    const child = recipe("child", [op("melt", { out: { main: {} }, ...timed("2 h") })], "melt.main");
    const use = {
      id: "u",
      kind: "use",
      product: productId("water"),
      qty: "100 g",
      measured: "after",
      select: { implementation: "child" },
    };
    const parent = recipe("parent", [use, op("mix", { after: ["u"], ...timed("1 h") })], "mix");
    const lib = library(child, parent);
    const exp = expand(lib, "parent");
    expect(exp.issues).toEqual([]);
    expect(exp.nodes.find((n) => n.path === "mix")?.after).toEqual(["u/melt"]);
    const timeline = schedule(exp, lib);
    expect(validateTimeline(exp, lib, timeline)).toEqual([]);
    const task = (node: string) => timeline.tasks.find((t) => t.node === node);
    expect(task("mix")?.start).toBeGreaterThanOrEqual(task("u/melt")?.end ?? Number.NaN);
  });

  it("names a node path for after, start-when, and finish-together through a choice returning a named port", () => {
    const parent = recipe(
      "parent",
      [
        op("boil", { out: { main: {} }, ...timed("10 min") }),
        { id: "skim", kind: "choice", default: "keep", options: { keep: { inline: [], result: "boil.main" } } },
        op("toast", { after: ["skim"], control: [{ type: "finish-together", with: "skim" }], ...timed("5 min") }),
        op("chill", { control: [{ type: "start-when", from: "skim" }], ...timed("5 min") }),
      ],
      "toast",
    );
    const exp = expand(library(parent), "parent");
    const node = (path: string) => exp.nodes.find((n) => n.path === path);
    expect(node("toast")?.after).toEqual(["boil"]);
    expect(node("toast")?.control).toEqual([{ type: "finish-together", with: "boil" }]);
    expect(node("chill")?.control).toEqual([{ type: "start-when", from: "boil" }]);
  });
});

import { productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { Implementation, type Interjection } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";
import { renderTimeline, schedule } from "../src/schedule/index.ts";

function render(interject: Interjection, heat: "active" | "passive" = "passive") {
  const impl = Implementation.parse({
    id: "soup",
    params: {},
    produces: [{ port: "out", product: productId("soup") }],
    nodes: [
      { id: "salt", kind: "use", product: productId("salt"), select: { buy: {} }, qty: "2 g", measured: "after" },
      {
        id: "heat",
        kind: "op",
        technique: techniqueId("heat"),
        text: "Heat.",
        time: { attention: heat, duration: "5 min" },
      },
      {
        id: "simmer",
        kind: "op",
        technique: techniqueId("simmer"),
        text: "Simmer.",
        in: ["heat", { from: "salt", interject }],
        time: { attention: "passive", duration: "20 min" },
      },
    ],
    outputs: { out: { from: "simmer" } },
  });
  const lib = buildLibrary([
    {
      format: "recipe-graph/2.0",
      products: [
        { id: productId("salt"), slug: "salt", name: "Salt" },
        { id: productId("soup"), slug: "soup", name: "Soup" },
      ],
      implementations: [impl],
    },
  ]);
  const exp = expand(lib, impl.id);
  const tl = schedule(exp, lib);
  expect(lib.issues).toEqual([]);
  expect(exp.issues).toEqual([]);
  expect(tl.issues).toEqual([]);
  return renderTimeline(tl, exp, 18 * 60);
}

describe("start by in the text timeline", () => {
  it("starts at the salt addition when a passive simmer needs no other cook work", () => {
    const text = render({ at: "10 min", cost: "15 s" });
    expect(text).toMatch(/17:50 +cook +add salt to simmer/);
    expect(text).toContain("serve by 18:00; start by 17:50, 10 min before (first timed hands-on work)");
    expect(text).toContain("First scheduled step at 17:35, 25 min before");
  });

  it("starts at the first of several additions", () => {
    const text = render({ every: "8 min" });
    expect(text).toMatch(/17:48 +cook +add salt to simmer/);
    expect(text).toMatch(/17:56 +cook +add salt to simmer/);
    expect(text).toContain("start by 17:48, 12 min before");
  });

  it("keeps an earlier active step as the start", () => {
    expect(render({ at: "10 min" }, "active")).toContain("start by 17:35, 25 min before");
  });

  it("keeps a zero hands-on span and shows the passive start when the only addition takes no cook time", () => {
    const text = render({ at: "10 min", cost: "0 s" });
    expect(text).toContain("span 0 s");
    expect(text).toMatch(/17:50 +cook +add salt to simmer/);
    expect(text).toContain("serve by 18:00; no timed hands-on work");
    expect(text).toContain("First scheduled step at 17:35, 25 min before");
    expect(text).not.toContain("start by 18:00");
    expect(text).not.toContain("Allow time");
  });
});

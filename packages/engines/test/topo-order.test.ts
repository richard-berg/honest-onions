import { describe, expect, it } from "vitest";
import { topoOrder } from "../src/core/index.ts";

describe("topoOrder on a recipe graph", () => {
  it("picks a newly ready node before an already ready node later in source order", () => {
    const nodes = [
      { id: "whisk", deps: ["eggs"] },
      { id: "eggs", deps: [] },
      { id: "grease-pan", deps: [] },
    ];

    const order = topoOrder(nodes, (n) => n.deps);
    expect(order.map((n) => n.id)).toEqual(["eggs", "whisk", "grease-pan"]);
  });

  it("orders parallel branches by source order and waits for both before the join", () => {
    const nodes = [
      { id: "fold", deps: ["beat-yolks", "whip-whites"] },
      { id: "whip-whites", deps: ["separate-eggs"] },
      { id: "beat-yolks", deps: ["separate-eggs"] },
      { id: "separate-eggs", deps: [] },
    ];

    const order = topoOrder(nodes, (n) => n.deps);
    expect(order.map((n) => n.id)).toEqual(["separate-eggs", "whip-whites", "beat-yolks", "fold"]);
  });

  it("throws when a cycle remains after independent steps can finish", () => {
    const nodes = [
      { id: "bake", deps: ["cool"] },
      { id: "cool", deps: ["bake"] },
      { id: "wash", deps: [] },
      { id: "slice", deps: ["wash"] },
    ];

    expect(() => topoOrder(nodes, (n) => n.deps)).toThrow(/cycle/i);
  });
});

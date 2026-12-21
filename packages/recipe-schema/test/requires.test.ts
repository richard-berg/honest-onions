import { describe, expect, it } from "vitest";
import { Implementation, canonicalForm } from "../src/index.ts";

const impl = (roll: unknown) =>
  Implementation.parse({
    id: "t",
    params: {},
    produces: [{ port: "out", product: "p" }],
    nodes: [
      { id: "dough", kind: "input", product: "pie-dough", qty: "1" },
      { id: "roll", kind: "op", technique: "roll", text: "roll", in: [roll] },
    ],
    outputs: { out: { from: "roll" } },
  });

const written = (roll: unknown) => canonicalForm(impl(roll)).nodes[1];

describe("requires on an input edge", () => {
  it("is kept, with a list of accepted values as a set", () => {
    const edge = { from: "dough", requires: { temp: ["room", "cold"] } };
    expect(written(edge)).toMatchObject({ in: [{ from: "dough", requires: { temp: ["cold", "room"] } }] });
  });

  it("is omitted when empty, leaving the port ref", () => {
    expect(written({ from: "dough", requires: {} })).toMatchObject({ in: ["dough"] });
  });

  it("rejects a value that isn't a state", () => {
    expect(() => impl({ from: "dough", requires: { temp: 65 } })).toThrow();
  });
});

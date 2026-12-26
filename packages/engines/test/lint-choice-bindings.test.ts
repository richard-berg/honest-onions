import { describe, expect, it } from "vitest";
import { Implementation, type UseOption } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { lintImplementation } from "../src/lint/index.ts";

const lib = buildLibrary([]);
const water = { id: "water", kind: "input", product: "water", qty: "1 L" };
const whole = { from: "water" };
const measured = { from: "water", qty: "500 mL" };
const option = (implementation: string, bind: UseOption["bind"]) => ({
  product: "stock",
  qty: "1 L",
  measured: "after",
  select: { implementation },
  bind,
});
const choice = (light: UseOption["bind"], dark: UseOption["bind"], id = "stock") => ({
  id,
  kind: "choice",
  default: "light",
  options: { light: option("light-stock", light), dark: option("dark-stock", dark) },
});

function doubleUse(nodes: unknown[], inputs = ["stock"]) {
  const impl = Implementation.parse({
    id: "soup",
    produces: [{ port: "out", product: "soup" }],
    params: {},
    nodes: [...nodes, { id: "finish", kind: "op", technique: "mix", text: "Mix", in: inputs }],
    outputs: { out: { from: "finish" } },
  });
  return lintImplementation(impl, lib).filter((s) => s.rule === "double-use");
}

describe("double-use across choice bindings", () => {
  it("allows either pinned recipe to take the same whole input", () => {
    expect(doubleUse([water, choice({ base: whole }, { base: whole })])).toEqual([]);
  });

  it("flags two whole bindings within a non-default option", () => {
    const stock = choice({}, { base: whole, rinse: whole });
    expect(doubleUse([water, stock])).toMatchObject([{ at: "soup/water", severity: "error" }]);
  });

  it("still flags an independent step that takes the input alongside either option", () => {
    const stock = choice({ base: whole }, { base: whole });
    const heat = { id: "heat", kind: "op", technique: "heat", text: "Heat", in: ["water"] };
    expect(doubleUse([water, stock, heat], ["stock", "heat"])).toMatchObject([
      { at: "soup/water", message: "taken whole by more than one step: stock, heat" },
    ]);
  });

  it("allows whole and measured draws in different options but flags them together", () => {
    expect(doubleUse([water, choice({ base: whole }, { base: measured })])).toEqual([]);
    expect(doubleUse([water, choice({ base: whole }, { base: whole, rinse: measured })])).toMatchObject([
      { at: "soup/water" },
    ]);
  });

  it("only flags two bindings of the remainder when they can run together", () => {
    const rest = { from: "water", qty: "remainder" };
    expect(doubleUse([water, choice({ base: rest }, { base: rest })])).toEqual([]);
    expect(doubleUse([water, choice({ base: rest }, { base: rest, rinse: rest })])).toMatchObject([
      { at: "soup/water" },
    ]);
  });

  it("checks whole and measured draws of a single port within each option", () => {
    const strain = { id: "strain", kind: "op", technique: "strain", text: "Strain", out: { liquid: {} } };
    const liquid = { from: "strain.liquid" };
    const half = { ...liquid, qty: "500 mL" };
    expect(doubleUse([strain, choice({ base: liquid }, { base: half })])).toEqual([]);
    expect(doubleUse([strain, choice({ base: liquid }, { base: liquid, rinse: half })])).toMatchObject([
      { at: "soup/strain.liquid" },
    ]);
  });

  it("treats choices at different nodes as independent even when they use different option keys", () => {
    const first = choice({ base: whole }, {});
    const second = choice({}, { base: whole }, "second");
    expect(doubleUse([water, first, second], ["stock", "second"])).toMatchObject([{ at: "soup/water" }]);
  });
});

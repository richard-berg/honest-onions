import { describe, expect, it } from "vitest";
import { Bundle, FORMAT, parseQuantity } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";

const dressing = {
  product: "dressing",
  qty: "100 g",
  measured: "after",
  select: { implementation: "make-dressing" },
  bind: {
    base: { from: "oil", qty: "50 %" },
    acid: { from: "vinegar", qty: "20 g" },
    finish: { from: "oil", qty: "remainder" },
  },
};

describe.each([
  { kind: "use", ...dressing },
  { kind: "choice", default: "made", options: { made: dressing } },
])("bindings on a $kind", (node) => {
  const bundle = Bundle.parse({
    format: FORMAT,
    products: ["oil", "vinegar", "dressing"].map((id) => ({ id, name: id })),
    implementations: [
      {
        id: "make-dressing",
        produces: [{ port: "out", product: "dressing" }],
        params: { yield: { kind: "scale", default: "100 g" } },
        nodes: [
          { id: "base", kind: "input", product: "oil", open: true },
          { id: "acid", kind: "input", product: "vinegar", open: true },
          { id: "finish", kind: "input", product: "oil", open: true },
          { id: "mix", kind: "op", technique: "mix", text: "Mix.", in: ["base", "acid", "finish"] },
        ],
        outputs: { out: { from: "mix" } },
      },
      {
        id: "parent",
        produces: [{ port: "out", product: "dressing" }],
        params: { guests: { kind: "scale", default: "2 {guest}" } },
        nodes: [
          { id: "oil", kind: "input", product: "oil", qty: "80 g" },
          { id: "vinegar", kind: "input", product: "vinegar", qty: "20 g" },
          { id: "dressing", ...node },
        ],
        outputs: { out: { from: "dressing" } },
      },
    ],
  });
  const lib = buildLibrary([bundle]);

  it.each([
    { scale: "half", guests: "1 {guest}", vinegar: "10 g" },
    { scale: "double", guests: "4 {guest}", vinegar: "40 g" },
  ])("keeps shares and the remainder but scales absolute amounts at $scale size", ({ guests, vinegar }) => {
    const exp = expand(lib, "parent", { params: { guests } });
    expect(exp.issues).toEqual([]);
    const inputs = (id: string) => exp.nodes.find((n) => n.path === `dressing/${id}`)?.inputs;
    expect(inputs("acid")).toEqual([{ from: "vinegar", qty: parseQuantity(vinegar) }]);
    expect(inputs("finish")).toEqual([{ from: "oil", qty: "remainder" }]);
    expect(inputs("base")).toEqual([{ from: "oil", qty: parseQuantity("50 %") }]);
  });
});

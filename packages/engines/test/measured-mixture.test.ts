import { expect, it } from "vitest";
import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { buildLibrary, expand, graphIssues } from "../src/core/index.ts";
import { renderPrint } from "../src/render/index.ts";
import { schedule } from "../src/schedule/index.ts";
import { equipmentId, productId, techniqueId } from "./references.ts";

function mixture(qty?: string, vessel = "pot") {
  const vegetables = ["carrot", "potato"];
  const lib = buildLibrary([
    Bundle.parse({
      format: FORMAT,
      products: vegetables.map((name) => ({ id: productId(name), name, slug: name })),
      implementations: [
        {
          id: "stew",
          name: "Stew",
          params: {},
          produces: [{ port: "out", product: productId("stew") }],
          equipment: Object.fromEntries(["pot", vessel].map((key) => [key, { type: equipmentId("pot") }])),
          nodes: [
            ...vegetables.map((id) => ({ id, kind: "input", product: productId(id), qty: "100 g" })),
            {
              id: "add",
              kind: "op",
              text: "Add carrots and potatoes to the pot.",
              technique: techniqueId("combine"),
              in: vegetables,
              uses: ["pot"],
              out: { mixture: qty ? { qty } : {} },
              time: { attention: "active", duration: "10 s" },
            },
            {
              id: "cook",
              kind: "op",
              text: "Simmer until tender.",
              technique: techniqueId("simmer"),
              in: [{ from: "add.mixture", timing: true }],
              uses: [vessel],
              time: { attention: "passive", duration: { per: "100 g", batch: "2 min" } },
            },
          ],
          outputs: { out: { from: "cook" } },
        },
      ],
    }),
  ]);
  const exp = expand(lib, "stew");
  expect(graphIssues(lib.implementations.get("stew")!)).toEqual([]);
  expect(exp.issues).toEqual([]);
  return { printed: renderPrint(exp, lib), timeline: schedule(exp, lib) };
}
it("prints additions and simmering in one pot together and times the measured mixture", () => {
  const { printed, timeline } = mixture("200 g");
  expect(timeline.tasks.map((t) => [t.node, t.end - t.start])).toEqual([
    ["add", 10],
    ["cook", 240],
  ]);
  expect(printed).toContain(
    "1. Add carrots and potatoes to the pot. [10 sec; active] Simmer until tender. [batch 2 min per 100 g; passive]",
  );
  expect(printed).not.toContain("2. Simmer");
});
it("leaves separate instructions for distinct vessels", () => {
  expect(mixture("200 g", "other").printed).toContain("2. Simmer");
});
it.each([undefined, "2 L"])("reports missing or incompatible mixture mass (%s)", (qty) => {
  expect(mixture(qty).timeline.issues).toContain("cook: timing input has no usable measure against 100 g");
});

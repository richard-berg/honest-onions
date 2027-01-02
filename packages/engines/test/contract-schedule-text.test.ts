import { equipmentId, productId, techniqueId } from "./references.ts";
import { describe, expect, it } from "vitest";
import { EquipmentSnapshot, EquipmentType, Implementation } from "@honestonions/recipe-schema";
import { referenceLabels, buildEquipmentRegistry, buildLibrary, expand, resolveEquipment } from "../src/core/index.ts";
import { type ScheduleOptions, renderTimeline, schedule } from "../src/schedule/index.ts";

const H = 3600;

function render(impl: Implementation, options: ScheduleOptions) {
  const lib = buildLibrary([{ format: "recipe-graph/2.0", implementations: [impl] }]);
  const exp = expand(lib, impl.id);
  const tl = schedule(exp, lib, options);
  expect(tl.issues).toEqual([]);
  return renderTimeline(
    tl,
    exp,
    18 * 60,
    options.equipment && referenceLabels({ techniques: new Map() }, options.equipment.registry),
  );
}

describe("inferred steps in the text timeline", () => {
  it.each([
    {
      action: "enter",
      technique: techniqueId("chill"),
      attention: "passive",
      duration: "1 h",
      early: 2 * H,
      late: 600,
    },
    { action: "enter", technique: techniqueId("chill"), attention: "active", duration: "30 min", early: H, late: 600 },
    { action: "exit", technique: techniqueId("warm"), attention: "active", duration: "5 min", early: H, late: 900 },
  ])(
    "labels the $attention fridge $action step as inferred storage",
    ({ action, technique, attention, duration, early, late }) => {
      const step = { technique, text: technique, time: { attention, duration } };
      const mix = { kind: "op", technique: techniqueId("mix"), time: { attention: "active", duration: "10 min" } };
      const impl = Implementation.parse({
        id: "stored",
        produces: [{ port: "out", product: productId("water") }],
        params: {},
        equipment: {},
        nodes: [
          { ...mix, id: "make", text: "make", storage: [{ condition: "fridge", max: "3 d", [action]: step }] },
          { ...mix, id: "finish", text: "finish", in: ["make"] },
        ],
        outputs: { out: { from: "finish" } },
      });
      const text = render(impl, {
        available: [
          [-20 * H - early, -20 * H],
          [-late, 0],
        ],
      });
      expect(text).toContain(`make:${action} (${action} storage; inferred)`);
      expect(text).not.toContain("preheat");
    },
  );

  it("keeps the inferred preheat label for an oven", () => {
    const registry = buildEquipmentRegistry([
      EquipmentType.parse({
        id: equipmentId("oven"),
        slug: "oven",
        name: "Oven",
        unattended: false,
        preheat: "15 min",
      }),
    ]);
    const kitchen = resolveEquipment(
      EquipmentSnapshot.parse({
        format: "recipe-graph/2.0",
        id: "kitchen",
        name: "Kitchen",
        items: [{ type: equipmentId("oven") }],
      }),
      registry,
    );
    const impl = Implementation.parse({
      id: "baked",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: { oven: { type: equipmentId("oven") } },
      nodes: [
        {
          id: "bake",
          kind: "op",
          technique: techniqueId("bake"),
          text: "bake",
          uses: ["oven"],
          settings: { oven: "350 [degF]" },
          time: { attention: "passive", duration: "20 min" },
        },
      ],
      outputs: { out: { from: "bake" } },
    });
    expect(render(impl, { equipment: { kitchen, registry } })).toContain("preheat@oven (preheat; inferred)");
  });
});

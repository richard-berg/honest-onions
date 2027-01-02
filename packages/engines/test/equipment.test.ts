import { equipmentId, productId, techniqueId } from "./references.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Bundle,
  EquipmentSnapshot,
  EquipmentType,
  EquipmentTypes,
  Implementation,
  parseStrictJson,
} from "@honestonions/recipe-schema";
import {
  buildEquipmentRegistry,
  buildLibrary,
  canServe,
  equipmentIssues,
  resolveEquipment,
} from "../src/core/index.ts";

const refDir = join(import.meta.dirname, "../../reference-data");
const read = (path: string) => parseStrictJson(readFileSync(path, "utf8"));
const types = EquipmentTypes.parse(read(join(refDir, "equipment-types.json"))).equipment_types;
const reg = buildEquipmentRegistry(types);
const kitchen = EquipmentSnapshot.parse(read(join(refDir, "kitchens/typical-us-apartment.json")));

const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(fixtures)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(read(join(fixtures, f)))),
);

describe("equipment types (#63)", () => {
  it("are consistent, and name every type the fixtures' slots use", () => {
    expect(reg.issues).toEqual([]);
    for (const impl of lib.implementations.values()) expect(equipmentIssues(impl, reg)).toEqual([]);
  });

  it("resolve aliases to one canonical type", () => {
    expect(reg.byName.get("mixing-bowl")?.id).toBe(equipmentId("bowl"));
    expect(reg.byName.get("fine-mesh-sieve")?.id).toBe(equipmentId("fine-mesh-strainer"));
    expect(reg.byName.get("fridge")?.id).toBe(equipmentId("refrigerator"));
  });

  it("serve a slot by type, alias, or what they satisfy, never the reverse", () => {
    expect(canServe(reg, "dutch-oven", "pot")).toBe(true);
    expect(canServe(reg, "stainless-steel-pot", "pot")).toBe(true);
    expect(canServe(reg, "fine-mesh-sieve", "strainer")).toBe(true);
    expect(canServe(reg, "pot", "dutch-oven")).toBe(false);
    expect(canServe(reg, "pot", "no-such-thing")).toBe(false);
  });

  it("are safe to leave by type: heat and motors aren't; the fridge, freezer, and vessels are (domain model › Unattended)", () => {
    for (const id of ["oven", "burner", "charcoal-grill", "microwave", "waffle-iron", "stand-mixer"])
      expect(reg.types.get(equipmentId(id))?.unattended).toBe(false);
    for (const id of ["refrigerator", "freezer", "bowl", "wire-rack", "pressure-cooker"])
      expect(reg.types.get(equipmentId(id))?.unattended).toBe(true);
  });

  it("report inconsistencies", () => {
    const t = (x: object) => EquipmentType.parse({ name: "x", unattended: true, ...x });
    const bad = buildEquipmentRegistry([
      t({ id: equipmentId("a"), slug: "a", aliases: ["b"] }),
      t({ id: equipmentId("b"), slug: "b" }),
      t({ id: equipmentId("a"), slug: "a" }),
      t({ id: equipmentId("c"), slug: "c", satisfies: [equipmentId("zzz")], clean: "1 [cup_us]" }),
      t({ id: equipmentId("d"), slug: "d", consumable: true, holds: 2 }),
    ]);
    expect(bad.issues).toEqual([
      `duplicate equipment type ${equipmentId("a")}`,
      `equipment b names both ${equipmentId("a")} and ${equipmentId("b")}`,
      `equipment type c: satisfies unknown type ${equipmentId("zzz")}`,
      "equipment type c: clean 1 [cup_us] is not a duration",
      "equipment type d: a consumable takes no holds, preheat, or clean",
    ]);
    expect(EquipmentType.safeParse({ id: equipmentId("e"), slug: "e", name: "e" }).success).toBe(false);
  });

  it("flag recipe slots with an unknown type or none", () => {
    const impl = Implementation.parse({
      id: "slots",
      produces: [{ port: "out", product: productId("water") }],
      params: {},
      equipment: {
        a: { type: equipmentId("bowl") },
        b: { type: equipmentId("hovercraft") },
        c: { size: "large" },
        d: { choice: [{ type: equipmentId("hand-mixer") }, { type: equipmentId("jetpack") }] },
      },
      nodes: [{ id: "op", kind: "op", technique: techniqueId("x"), text: "x" }],
      outputs: { out: { from: "op" } },
    });
    expect(equipmentIssues(impl, reg)).toEqual([
      `slots: equipment b: unknown type ${equipmentId("hovercraft")}`,
      "slots: equipment c names no type",
      `slots: equipment d: unknown type ${equipmentId("jetpack")}`,
    ]);
  });
});

describe("equipment snapshots (#63)", () => {
  it("resolve the sample kitchen: canonical types, counts, holds, and unattended from the type", () => {
    const r = resolveEquipment(kitchen, reg);
    expect(r.issues).toEqual([]);
    expect(r.items.find((i) => i.type === equipmentId("oven"))).toEqual({
      type: equipmentId("oven"),
      count: 1,
      holds: 2,
      unattended: false,
      attributes: {},
    });
    expect(r.items.find((i) => i.type === equipmentId("burner"))?.count).toBe(4);
    expect(r.items.find((i) => i.type === equipmentId("refrigerator"))).toMatchObject({
      holds: "unlimited",
      unattended: true,
    });
    expect(r.items.some((i) => i.type === equipmentId("stand-mixer"))).toBe(false);
  });

  it("apply the household's overrides and report unknown types and consumables", () => {
    const snap = EquipmentSnapshot.parse({
      format: "recipe-graph/2.0",
      id: "ours",
      name: "Ours",
      items: [
        { type: equipmentId("oven"), unattended: true, holds: 3 },
        { type: equipmentId("bowl"), count: 3 },
        { type: equipmentId("hovercraft") },
        { type: equipmentId("plastic-wrap") },
      ],
    });
    const r = resolveEquipment(snap, reg);
    expect(r.items).toEqual([
      { type: equipmentId("oven"), count: 1, holds: 3, unattended: true, attributes: {} },
      { type: equipmentId("bowl"), count: 3, holds: 1, unattended: true, attributes: {} },
    ]);
    expect(r.issues).toEqual([
      `ours: unknown equipment type ${equipmentId("hovercraft")}`,
      "ours: plastic-wrap is a consumable, not equipment",
    ]);
  });
});

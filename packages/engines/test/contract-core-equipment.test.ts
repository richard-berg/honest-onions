import { expect, it } from "vitest";
import { EquipmentType } from "@honestonions/recipe-schema";
import { buildEquipmentRegistry, canServe } from "../src/core/index.ts";

it.each([
  { order: "before", satisfies: ["missing", "pot"] },
  { order: "after", satisfies: ["pot", "missing"] },
])("a Dutch oven can serve a pot even when an unknown type appears $order it in satisfies", ({ satisfies }) => {
  const reg = buildEquipmentRegistry([
    EquipmentType.parse({ id: "dutch-oven", name: "Dutch oven", unattended: true, satisfies }),
    EquipmentType.parse({ id: "pot", name: "Pot", unattended: true }),
    EquipmentType.parse({ id: "bowl", name: "Bowl", unattended: true }),
  ]);

  expect(canServe(reg, "dutch-oven", "pot")).toBe(true);
  expect(canServe(reg, "dutch-oven", "bowl")).toBe(false);
  expect(canServe(reg, "pot", "dutch-oven")).toBe(false);
  expect(reg.issues).toEqual(["equipment type dutch-oven: satisfies unknown type missing"]);
});

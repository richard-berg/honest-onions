// @vitest-environment jsdom
import { Version } from "@honestonions/recipe-schema";
import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const version = Version.parse({
  format: "recipe-graph/1.0",
  implementation: {
    id: "soup",
    params: {
      texture: { kind: "state", default: "smooth" },
      amount: { kind: "quantity", default: "250 g" },
    },
    produces: [{ port: "out", product: "soup" }],
    nodes: [
      { id: "peas", kind: "input", product: "peas", qty: "100 g" },
      { id: "broth", kind: "use", product: "broth", qty: "200 g", measured: "after", select: { buy: {} } },
      { id: "mix", kind: "op", technique: "mix", text: "Mix.", in: ["peas", "broth"] },
    ],
    outputs: { out: { from: "mix" } },
  },
  parents: [],
  lock: {},
});

test.each(["peas", "broth"])("a new state reference in the amount of %s blocks saving until corrected", async (id) => {
  const target = `sha-256:${"a".repeat(64)}`;
  const { user, requests } = renderAt("/recipes/soup/edit", {
    "GET /api/v1/recipes/soup": () =>
      json({ ref: "soup", target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/soup/check": () => json({ issues: [], findings: [] }),
  });
  const amount = await screen.findByRole("textbox", { name: `Amount of ${id}` });
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  const problem = `soup/${id}: state param $texture is not a quantity`;

  await user.clear(amount);
  await user.type(amount, "$texture");
  await user.tab();
  expect(save.disabled).toBe(true);
  expect(screen.getByText(problem)).toBeDefined();
  await user.click(save);
  expect(requests).not.toContain("POST /api/v1/recipes/soup/versions");

  await user.clear(amount);
  await user.type(amount, "$amount");
  await user.tab();
  expect(screen.queryByText(problem)).toBeNull();
  expect(save.disabled).toBe(false);
});

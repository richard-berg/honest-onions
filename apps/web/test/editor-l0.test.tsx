// @vitest-environment jsdom
import { FORMAT, Version } from "@honestonions/recipe-schema";
import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const version = Version.parse({
  format: FORMAT,
  implementation: {
    id: "toast-l0",
    name: "Toast",
    maturity: "L0",
    raw_ingredients: ["2 slices bread", "Butter to taste"],
    produces: [{ port: "out", product: "toast" }],
    params: {},
    nodes: [
      { id: "step-1", kind: "op", technique: "step", text: "Toast the bread." },
      { id: "step-2", kind: "op", technique: "step", text: "Butter it.", after: ["step-1"] },
    ],
    outputs: { out: { from: "step-2" } },
  },
  parents: [],
  lock: {},
});

test("appending steps to an L0 import keeps its ordered steps and raw ingredients through undo and save", async () => {
  const target = `sha-256:${"a".repeat(64)}`;
  const checked: unknown[] = [];
  const saved: unknown[] = [];
  const { user } = renderAt("/recipes/toast/edit", {
    "GET /api/v1/recipes/toast": () =>
      json({ ref: "toast", target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/toast/check": async (request) => {
      checked.push(await request.json());
      return json({ issues: [], findings: [] });
    },
    "POST /api/v1/recipes/toast/versions": async (request) => {
      saved.push(await request.json());
      return json({ id: `sha-256:${"b".repeat(64)}`, seq: 2 }, 201);
    },
  });

  const add = await screen.findByRole("button", { name: "Add a step" });
  await user.click(add);
  await user.click(add);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(checked).toHaveLength(4);
    expect(saved).toHaveLength(1);
  });

  const drafts = checked.map((body) => Version.parse(body));
  const original = version.implementation.nodes;
  const three = [...original, { id: "step", kind: "op", after: ["step-2"] }];
  const four = [...three, { id: "step-3", kind: "op", after: ["step"] }];
  expect(drafts.map((draft) => draft.implementation.nodes)).toMatchObject([original, three, four, three]);
  for (const { implementation } of drafts) {
    expect(implementation.maturity).toBe("L0");
    expect(implementation.raw_ingredients).toEqual(version.implementation.raw_ingredients);
  }
  expect(Version.parse(saved[0])).toEqual(drafts.at(-1));
});

// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const version = Version.parse({
  format: "recipe-graph/2.0",
  implementation: {
    id: "toast",
    name: "Toast",
    params: {},
    produces: [{ port: "out", product: localReferenceId("p", "toast") }],
    nodes: [
      { id: "bread", kind: "input", product: localReferenceId("p", "bread"), qty: "60 g" },
      {
        id: "butter",
        kind: "use",
        product: localReferenceId("p", "butter"),
        qty: "10 g",
        measured: "after",
        select: { implementation: "butter" },
      },
      {
        id: "spread",
        kind: "op",
        technique: localReferenceId("t", "spread"),
        in: ["bread", "butter"],
        text: "Butter the toast.",
      },
    ],
    outputs: { out: { from: "spread" } },
  },
  parents: [],
  lock: { butter: `sha-256:${"b".repeat(64)}` },
});

test("an invalid amount blocks extracting and inlining until the original amount is restored", async () => {
  const target = `sha-256:${"a".repeat(64)}`;
  const { user, requests } = renderAt("/recipes/toast/edit", {
    "GET /api/v1/recipes/toast": () =>
      json({ ref: "toast", target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/toast/check": () => json({ issues: [], findings: [] }),
  });
  await user.click(await screen.findByRole("checkbox", { name: "Select Step 1 (spread)" }));
  await user.type(screen.getByRole("textbox", { name: "Name of the new recipe" }), "Buttered toast");
  const extract = screen.getByRole<HTMLButtonElement>("button", { name: "Extract" });
  const inline = screen.getByRole<HTMLButtonElement>("button", { name: "Inline butter" });
  await user.click(await screen.findByRole("button", { name: "Advanced amount for bread" }));
  const amount = screen.getByRole<HTMLInputElement>("textbox", { name: "Amount of bread" });
  expect(extract.disabled).toBe(false);
  expect(inline.disabled).toBe(false);

  const before = requests.length;
  await user.clear(amount);
  await user.type(amount, "lots");
  await user.tab();
  expect(amount.value).toBe("lots");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo" }).disabled).toBe(true);
  expect.soft(extract.disabled).toBe(true);
  expect.soft(inline.disabled).toBe(true);
  await user.click(extract);
  await user.click(inline);
  expect(requests.slice(before)).toEqual([]);

  await user.clear(amount);
  await user.type(amount, "60 g");
  await user.tab();
  expect(extract.disabled).toBe(false);
  expect(inline.disabled).toBe(false);
});

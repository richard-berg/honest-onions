// Target: apps/web/test/import-links.test.tsx
// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const done = (recipes: { ref: string; title: string }[]) => ({
  id: "i1",
  status: "done",
  total: recipes.length,
  imported: recipes.length,
  duplicates: 0,
  failures: [],
  error: null,
  recipes,
});

const run = async (recipes: { ref: string; title: string }[]) => {
  const { user } = renderAt("/import", {
    "POST /api/v1/imports/url": () => json({ id: "i1" }, 202),
    "GET /api/v1/imports/i1": () => json(done(recipes)),
  });
  await user.type(await screen.findByRole("textbox", { name: "Recipe page address" }), "https://example.com/soup");
  await user.click(screen.getByRole("button", { name: "Import from web" }));
  await screen.findByRole("link", { name: "See your library" }, { timeout: 5000 });
};

describe("the import screen", () => {
  test("links each recipe the import added", async () => {
    await run([
      { ref: "toast", title: "Toast" },
      { ref: "jam", title: "Jam" },
    ]);
    expect(screen.getByRole("heading", { level: 2, name: "Added" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Toast" }).getAttribute("href")).toBe("/recipes/toast");
    expect(screen.getByRole("link", { name: "Jam" }).getAttribute("href")).toBe("/recipes/jam");
  }, 15_000);

  test("shows no Added list when nothing was added", async () => {
    await run([]);
    expect(screen.queryByRole("heading", { level: 2, name: "Added" })).toBeNull();
  }, 15_000);
});

// Target: apps/web/test/recipes.test.tsx
// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const heading = (level: number, name: string) => screen.findByRole("heading", { level, name });
const entry = (ref: string, title: string, maturity: string | null) => ({
  ref,
  target: `sha-256:${ref}`,
  seq: 1,
  title,
  maturity,
  updatedAt: "2026-12-20T00:00:00.000Z",
});
const library = {
  recipes: [
    entry("apple-pie", "Apple Pie", "L3"),
    entry("toast", "Toast", "L0"),
    entry("tomato-soup", "Tomato Soup", null),
  ],
};
const links = () =>
  screen
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"))
    .filter((href) => href?.startsWith("/recipes/"));
const shown = () => ({ "GET /api/v1/library": () => json(library) });

describe("the library screen", () => {
  test("links every recipe to its page and marks an L0 import", async () => {
    renderAt("/library", shown());
    const apple = await screen.findByRole("link", { name: "Apple Pie" });
    expect(apple.getAttribute("href")).toBe("/recipes/apple-pie");
    expect(links()).toEqual(["/recipes/apple-pie", "/recipes/toast", "/recipes/tomato-soup"]);
    expect(screen.getByRole("link", { name: "Toast" }).closest("li")?.textContent).toContain("Imported");
    expect(apple.closest("li")?.textContent).not.toContain("Imported");
  });

  test("searches by title, ignoring case", async () => {
    const { user } = renderAt("/library", shown());
    await screen.findByRole("link", { name: "Apple Pie" });
    const search = screen.getByRole("searchbox", { name: "Search titles" });
    await user.type(search, "TO");
    expect(links()).toEqual(["/recipes/toast", "/recipes/tomato-soup"]);
    await user.clear(search);
    await user.type(search, "zebra");
    expect(links()).toEqual([]);
    expect(screen.getByRole("main").textContent).toContain("No recipes match.");
  });

  test("filters imports from converted recipes", async () => {
    const { user } = renderAt("/library", shown());
    await screen.findByRole("link", { name: "Apple Pie" });
    const show = screen.getByRole("combobox", { name: "Show" });
    await user.selectOptions(show, "Imported");
    expect(links()).toEqual(["/recipes/toast"]);
    await user.selectOptions(show, "Converted");
    expect(links()).toEqual(["/recipes/apple-pie", "/recipes/tomato-soup"]);
    await user.selectOptions(show, "All");
    expect(links()).toHaveLength(3);
  });

  test("an empty library points to import", async () => {
    renderAt("/library", { "GET /api/v1/library": () => json({ recipes: [] }) });
    expect((await screen.findByRole("link", { name: "Import a recipe" })).getAttribute("href")).toBe("/import");
  });

  test("explains a failure", async () => {
    renderAt("/library", { "GET /api/v1/library": () => json({ status: 500 }, 500) });
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong. Try reloading the page.");
  });
});

const view = {
  ref: "apple-pie",
  target: "sha-256:pie",
  title: "Apple Pie",
  maturity: "L3",
  params: [{ name: "pies", kind: "scale", default: "1 {pie}", value: "1 {pie}" }],
  choices: [{ path: "syrup", options: ["maple", "sorghum"], option: "maple", by: "default" }],
  card: "## Apple Pie\n   ingredients:\n     - 2 apples",
  expanded: "# Apple Pie — expanded (scale ×1)\nsteps:\n  1. Peel.",
  shopping: [
    { product: "butter", name: "butter", totals: ["8 oz", "1 tbsp"], unquantified: [] },
    { product: "salt", name: "salt", totals: [], unquantified: ["to taste"] },
  ],
  issues: ["weights: something is off"],
};

/** A view API that records each request's query. */
function viewApi(body: unknown = view) {
  const queries: URLSearchParams[] = [];
  const fake = {
    "GET /api/v1/recipes/apple-pie/view": (request: Request) => {
      queries.push(new URL(request.url).searchParams);
      return json(body);
    },
  };
  return { fake, queries, last: () => queries.at(-1) };
}

describe("the recipe screen", () => {
  test("shows the card, the recipe at this scale, the shopping list, and problems", async () => {
    renderAt("/recipes/apple-pie", viewApi().fake);
    expect(await heading(1, "Apple Pie")).toBeDefined();
    await heading(2, "At this scale");
    await heading(2, "As written");
    await heading(2, "Shopping list");
    await heading(2, "Problems");
    const blocks = [...document.querySelectorAll("pre")].map((pre) => pre.textContent);
    expect(blocks).toContain(view.card);
    expect(blocks).toContain(view.expanded);
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toContain("butter: 8 oz + 1 tbsp");
    expect(items).toContain("salt: to taste");
    expect(items).toContain("weights: something is off");
    await waitFor(() => {
      expect(document.title).toBe("Apple Pie · Honest Onions");
    });
  });

  test("scales to the amount asked for", async () => {
    const api = viewApi();
    const { user } = renderAt("/recipes/apple-pie", api.fake);
    const pies = await screen.findByRole("textbox", { name: "pies" });
    expect((pies as HTMLInputElement).value).toBe("1 {pie}");
    await user.clear(pies);
    await user.type(pies, "2 {{pie}");
    await user.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => {
      expect(api.last()?.getAll("param")).toEqual(["pies=2 {pie}"]);
    });
  });

  test("takes a choice, keeping the scale in the address", async () => {
    const api = viewApi();
    const { user, router } = renderAt(`/recipes/apple-pie?param=${encodeURIComponent("pies=2 {pie}")}`, api.fake);
    await user.selectOptions(await screen.findByRole("combobox", { name: "syrup" }), "sorghum");
    await waitFor(() => {
      expect(api.last()?.getAll("choose")).toEqual(["syrup=sorghum"]);
    });
    expect(api.last()?.getAll("param")).toEqual(["pies=2 {pie}"]);
    expect(new URLSearchParams(router.state.location.search).getAll("choose")).toEqual(["syrup=sorghum"]);
  });

  test("an L0 import shows only what was written", async () => {
    const raw = { ...view, maturity: "L0", params: [], choices: [], expanded: null, shopping: [], issues: [] };
    renderAt("/recipes/apple-pie", viewApi(raw).fake);
    await heading(2, "As written");
    expect(screen.getByRole("main").textContent).toContain("Imported, not yet converted.");
    for (const name of ["At this scale", "Shopping list", "Problems"])
      expect(screen.queryByRole("heading", { name })).toBeNull();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  });

  test("a recipe that isn't there is explained", async () => {
    renderAt("/recipes/nope");
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't find that recipe.");
  });

  test("an amount the API refuses can be reset", async () => {
    const { user, router } = renderAt("/recipes/apple-pie?param=pies%3Dbanana", {
      "GET /api/v1/recipes/apple-pie/view": (request) =>
        new URL(request.url).searchParams.has("param") ? json({ status: 422 }, 422) : json(view),
    });
    expect((await screen.findByRole("alert")).textContent).toBe("That amount isn't one we understand.");
    await user.click(screen.getByRole("link", { name: "Reset" }));
    await heading(1, "Apple Pie");
    expect(router.state.location.search).toBe("");
  });
});

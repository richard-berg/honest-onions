// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

describe("the shell", () => {
  test.each([
    ["/library", "Library"],
    ["/recipes/abc", "Recipe"],
    ["/cooks/abc", "Cook"],
    ["/grocery", "Grocery list"],
    ["/import", "Import"],
    ["/members", "Members"],
    ["/nowhere", "Page not found"],
  ])("%s shows %s, in the document title too", async (path, title) => {
    renderAt(path);
    expect(await heading(title)).toBeDefined();
    expect(document.title).toBe(`${title} · Honest Onions`);
  });

  test("/ goes to the library", async () => {
    const { router } = renderAt("/");
    await heading("Library");
    expect(router.state.location.pathname).toBe("/library");
  });

  test("has a skip link, a labeled nav that marks the current screen, and a main landmark", async () => {
    renderAt("/grocery");
    await heading("Grocery list");
    expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#main");
    expect(screen.getByRole("navigation", { name: "Main" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Grocery" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("main").id).toBe("main");
  });

  test("a keyboard navigation moves focus to the new screen", async () => {
    const { user } = renderAt("/library");
    await heading("Library");
    expect(document.activeElement).toBe(document.body);
    screen.getByRole("link", { name: "Import" }).focus();
    await user.keyboard("{Enter}");
    await heading("Import");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("main"));
    });
  });
});

describe("the members screen", () => {
  const household = {
    id: "h1",
    name: "The Test Kitchen",
    role: "owner",
    members: [{ userId: "u1", name: "Ada", email: "ada@example.com", role: "owner" }],
  };

  test("lists the household's members", async () => {
    const { requests } = renderAt("/members", { "GET /api/v1/household": () => json(household) });
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(await screen.findByRole("heading", { level: 2, name: "The Test Kitchen" })).toBeDefined();
    expect(screen.getByRole("main").textContent).toContain("Ada (ada@example.com), owner");
    expect(requests).toContain("GET /api/v1/household");
  });

  test.each([
    [401, "Sign in to see your household."],
    [404, "You're not in a household yet."],
    [500, "Something went wrong. Try reloading the page."],
  ])("explains a %i", async (status, message) => {
    renderAt("/members", { "GET /api/v1/household": () => json({ status }, status) });
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });
});

// Target: apps/web/test/graph-view.test.tsx
// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const DOUGH = { path: "dough", name: "Pie Dough" };
const node = (path: string, kind: string, label: string, group: typeof DOUGH | null = null) => ({
  path,
  kind,
  label,
  group,
});
const graph = {
  nodes: [
    node("dough/flour", "input", "flour", DOUGH),
    node("dough/mix", "op", "Mix the dough.", DOUGH),
    node("dough/chill", "op", "Chill the dough.", DOUGH),
    node("apples", "input", "apples"),
    node("slice", "op", "Slice the apples."),
    node("fill", "op", "Fill the shell."),
  ],
  edges: [
    { from: "dough/flour", to: "dough/mix" },
    { from: "dough/mix", to: "dough/chill" },
    { from: "apples", to: "slice" },
    { from: "slice", to: "fill" },
    { from: "dough/chill", to: "fill" },
  ],
};
const view = (body: unknown = graph) => ({
  "GET /api/v1/recipes/apple-pie/view": () =>
    json({
      ref: "apple-pie",
      target: "sha-256:pie",
      title: "Apple Pie",
      maturity: "L3",
      params: [],
      choices: [],
      card: "the card",
      expanded: "the expansion",
      shopping: [],
      issues: [],
      graph: body,
    }),
});

const drawing = () => screen.findByRole("region", { name: "Recipe graph" });
const steps = () => screen.findByRole("region", { name: "Steps" });
const inGraph = async (name: string) => within(await drawing()).getByRole("button", { name });
const inSteps = async (name: string) => within(await steps()).getByRole("button", { name });
const pressed = (element: HTMLElement) => element.getAttribute("aria-pressed");
/** A node's height on the page, from its `translate(x, y)`. */
const heightOf = async (name: string) => {
  const found = /translate\(\s*[-\d.]+[ ,]+([-\d.]+)\s*\)/.exec((await inGraph(name)).getAttribute("transform") ?? "");
  return Number(found?.[1]);
};
const drawn = async () =>
  [...(await drawing()).querySelectorAll("path[data-from]")]
    .map((path) => `${path.getAttribute("data-from") ?? ""} > ${path.getAttribute("data-to") ?? ""}`)
    .sort();

describe("the recipe graph", () => {
  test("lists the steps in order beside a node for every part", async () => {
    renderAt("/recipes/apple-pie", view());
    const listed = within(await steps())
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(listed).toEqual(["Mix the dough.", "Chill the dough.", "Slice the apples.", "Fill the shell."]);
    for (const part of graph.nodes) expect(await inGraph(part.label)).toBeDefined();
  });

  test("lays each node below what it draws from, and draws every edge", async () => {
    renderAt("/recipes/apple-pie", view());
    const height = new Map<string, number>();
    for (const part of graph.nodes) height.set(part.path, await heightOf(part.label));
    for (const edge of graph.edges) expect(height.get(edge.to)).toBeGreaterThan(height.get(edge.from) ?? Infinity);
    expect(await drawn()).toEqual(graph.edges.map((edge) => `${edge.from} > ${edge.to}`).sort());
  });

  test("selecting a node selects its step, and selecting a step selects its node", async () => {
    const { user } = renderAt("/recipes/apple-pie", view());
    await user.click(await inGraph("Slice the apples."));
    expect(pressed(await inSteps("Slice the apples."))).toBe("true");
    expect(pressed(await inGraph("Slice the apples."))).toBe("true");
    expect(pressed(await inSteps("Fill the shell."))).toBe("false");
    await user.click(await inSteps("Fill the shell."));
    expect(pressed(await inGraph("Fill the shell."))).toBe("true");
    expect(pressed(await inGraph("Slice the apples."))).toBe("false");
  });

  test("a node is selected from the keyboard", async () => {
    const { user } = renderAt("/recipes/apple-pie", view());
    (await inGraph("Slice the apples.")).focus();
    await user.keyboard("{Enter}");
    expect(pressed(await inSteps("Slice the apples."))).toBe("true");
  });

  test("collapses a sub-recipe to one node and expands it again", async () => {
    const { user } = renderAt("/recipes/apple-pie", view());
    await user.click(await screen.findByRole("button", { name: "Collapse Pie Dough" }));
    expect(await inGraph("Pie Dough")).toBeDefined();
    expect(within(await drawing()).queryByRole("button", { name: "Mix the dough." })).toBeNull();
    expect(await drawn()).toEqual(["apples > slice", "dough > fill", "slice > fill"]);
    expect(within(await steps()).getAllByRole("listitem")).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Expand Pie Dough" }));
    expect(await inGraph("Mix the dough.")).toBeDefined();
    expect(await drawn()).toHaveLength(graph.edges.length);
  });

  test("a collapsed sub-recipe is selected when one of its steps is", async () => {
    const { user } = renderAt("/recipes/apple-pie", view());
    await user.click(await screen.findByRole("button", { name: "Collapse Pie Dough" }));
    await user.click(await inSteps("Chill the dough."));
    expect(pressed(await inGraph("Pie Dough"))).toBe("true");
  });

  test("shows no graph for a recipe without one", async () => {
    renderAt("/recipes/apple-pie", view(null));
    await screen.findByRole("heading", { name: "As written" });
    expect(screen.queryByRole("region", { name: "Recipe graph" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Steps" })).toBeNull();
  });
});

// Target: apps/web/test/editor-graph.test.tsx
// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const HEAD = `sha-256:${"a".repeat(64)}`;
const CHILD = `sha-256:${"b".repeat(64)}`;
type Draft = ReturnType<typeof Version.parse>;
type Nodes = Draft["implementation"]["nodes"];

const NODES = [
  { id: "bread", kind: "input", product: localReferenceId("p", "bread"), qty: "2 {slice}" },
  {
    id: "butter",
    kind: "use",
    product: localReferenceId("p", "butter"),
    qty: "10 g",
    measured: "before",
    select: { buy: {} },
  },
  { id: "brown", kind: "op", technique: localReferenceId("t", "toast"), in: ["bread"], text: "Toast the bread." },
  { id: "spread", kind: "op", technique: localReferenceId("t", "spread"), in: ["brown", "butter"], text: "Butter it." },
];

const versionOf = (nodes: unknown[] = NODES, lock: Record<string, string> = { butter: CHILD }) =>
  Version.parse({
    format: "recipe-graph/2.0",
    implementation: {
      id: "toast",
      name: "Toast",
      params: {},
      produces: [{ port: "out", product: localReferenceId("p", "toast") }],
      nodes,
      outputs: { out: { from: "spread" } },
    },
    parents: [],
    lock,
  });

/** A fake API for the editor, keeping every draft it was asked to save. */
function fake(version: Draft) {
  const saved: Draft[] = [];
  const routes: FakeApi = {
    "GET /api/v1/recipes/toast": () =>
      json({ ref: "toast", target: HEAD, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/toast/check": () => json({ issues: [], findings: [] }),
    "POST /api/v1/recipes/toast/versions": async (request) => {
      saved.push(Version.parse(await request.json()));
      return json({ id: CHILD, seq: 2 }, 201);
    },
    "GET /api/v1/products": () =>
      json({ products: [{ id: localReferenceId("p", "rye-bread"), slug: "rye-bread", name: "Rye bread" }] }),
  };
  return { routes, saved };
}

const part = (id: string) => screen.findByRole("region", { name: id });
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const drawing = () => screen.findByRole("region", { name: "Recipe graph" });
const inGraph = async (name: string) => within(await drawing()).getByRole("button", { name });
const edges = async () =>
  [...(await drawing()).querySelectorAll("path[data-from]")]
    .map((path) => `${path.getAttribute("data-from") ?? ""} > ${path.getAttribute("data-to") ?? ""}`)
    .sort();
const nodeOf = (draft: Draft | undefined, id: string) => draft?.implementation.nodes.find((node) => node.id === id);
const inputsOf = (nodes: Nodes | undefined, id: string) => {
  const node = nodes?.find((n) => n.id === id);
  return node?.kind === "op" ? (node.in ?? []) : undefined;
};

async function open(version: Draft = versionOf()) {
  const api = fake(version);
  const view = renderAt("/recipes/toast/edit", api.routes);
  await part("Step 2 (spread)");
  /** Saves the draft and returns what was sent. */
  const save = async () => {
    await view.user.click(await button("Save"));
    await waitFor(() => {
      expect(api.saved).toHaveLength(1);
    });
    return api.saved[0];
  };
  /** Drags from one drawn node to another. */
  const drag = async (from: string, to: string) => {
    const source = await inGraph(from);
    const target = await inGraph(to);
    await view.user.pointer([{ keys: "[MouseLeft>]", target: source }, { target }, { keys: "[/MouseLeft]", target }]);
  };
  return { ...api, ...view, save, drag };
}

describe("editing the recipe graph", () => {
  test("draws the draft's nodes and edges", async () => {
    await open();
    for (const name of ["bread", "butter", "Toast the bread.", "Butter it."]) expect(await inGraph(name)).toBeDefined();
    expect(await edges()).toEqual(["bread > brown", "brown > spread", "butter > spread"]);
  });

  test("adds a step, and a second one with its own id", async () => {
    const { user, save } = await open();
    await user.click(await button("Add a step"));
    await user.click(await button("Add a step"));
    expect(await part("Step 3 (combine)")).toBeDefined();
    expect(await part("Step 4 (combine)")).toBeDefined();
    const sent = await save();
    expect(nodeOf(sent, "step")).toEqual({
      id: "step",
      kind: "op",
      technique: localReferenceId("t", "combine"),
      text: "New step",
    });
    expect(nodeOf(sent, "step-2")).toMatchObject({ kind: "op" });
    expect(sent?.parents).toEqual([HEAD]);
  });

  test("adds an ingredient from a Product search", async () => {
    const { user, save } = await open();
    await user.type(await screen.findByRole("textbox", { name: "New ingredient" }), "rye");
    await user.click(await button("Add Rye bread"));
    expect(await part("rye-bread")).toBeDefined();
    expect(nodeOf(await save(), "rye-bread")).toEqual({
      id: "rye-bread",
      kind: "input",
      product: localReferenceId("p", "rye-bread"),
      qty: "1",
    });
  });

  test("connects by dragging, and the result moves on to the new last step", async () => {
    const { user, drag, save } = await open();
    await user.click(await button("Add a step"));
    await drag("Butter it.", "New step");
    expect(await edges()).toContain("spread > step");
    const sent = await save();
    expect(inputsOf(sent?.implementation.nodes, "step")).toEqual(["spread"]);
    expect(sent?.implementation.outputs).toEqual({ out: { from: "step" } });
  });

  test("connects from a step's own list of inputs", async () => {
    const { user, save } = await open();
    await user.click(await button("Add a step"));
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Add an input to Step 3 (combine)" }),
      "butter",
    );
    const sent = await save();
    expect(inputsOf(sent?.implementation.nodes, "step")).toEqual(["butter"]);
    expect(sent?.implementation.outputs).toEqual({ out: { from: "spread" } });
  });

  test("a drag onto an ingredient, onto itself, or along an edge already there changes nothing", async () => {
    const { drag } = await open();
    await drag("Toast the bread.", "butter");
    await drag("Toast the bread.", "Toast the bread.");
    await drag("Toast the bread.", "Butter it.");
    expect((await button("Save")).disabled).toBe(true);
    expect(await edges()).toHaveLength(3);
  });

  test("removes an edge", async () => {
    const { user, save } = await open();
    await user.click(await button("Remove butter from Step 2 (spread)"));
    expect(await edges()).toEqual(["bread > brown", "brown > spread"]);
    expect(inputsOf((await save())?.implementation.nodes, "spread")).toEqual(["brown"]);
  });

  test("removes an edge that a bind makes, listed once however many inputs it feeds", async () => {
    const bound = { ...NODES[1], bind: { base: { from: "bread" }, top: { from: "bread" } } };
    const { user, save } = await open(versionOf([NODES[0], bound, ...NODES.slice(2)]));
    expect(await edges()).toContain("bread > butter");
    await user.click(await button("Remove bread from butter"));
    expect(await edges()).not.toContain("bread > butter");
    const butter = nodeOf(await save(), "butter");
    expect(butter?.kind === "use" ? (butter.bind ?? {}) : undefined).toEqual({});
  });

  test("deletes an ingredient and every edge from it, and undo brings it back", async () => {
    const { user, save } = await open();
    await user.click(await button("Delete bread"));
    expect(screen.queryByRole("region", { name: "bread" })).toBeNull();
    expect(await edges()).toEqual(["brown > spread", "butter > spread"]);
    await user.click(await button("Undo"));
    expect(await part("bread")).toBeDefined();
    await user.click(await button("Delete bread"));
    const sent = await save();
    expect(nodeOf(sent, "bread")).toBeUndefined();
    expect(inputsOf(sent?.implementation.nodes, "brown")).toEqual([]);
  });

  test("deleting a sub-recipe's use drops its lock entry", async () => {
    const { user, save } = await open();
    await user.click(await button("Delete butter"));
    const sent = await save();
    expect(sent?.lock).toEqual({});
    expect(inputsOf(sent?.implementation.nodes, "spread")).toEqual(["brown"]);
  });

  test("deleting a node removes the ordering, control, and bind references to it", async () => {
    const version = versionOf(
      [
        ...NODES.slice(0, 1),
        { ...NODES[1], bind: { base: { from: "brown" } } },
        ...NODES.slice(2, 3),
        {
          ...NODES[3],
          after: ["brown"],
          control: [{ type: "start-when", from: "brown" }],
        },
      ],
      { butter: CHILD },
    );
    const { user, save } = await open(version);
    await user.click(await button("Delete Step 1 (toast)"));
    const sent = await save();
    expect(nodeOf(sent, "spread")).toEqual({
      id: "spread",
      kind: "op",
      technique: localReferenceId("t", "spread"),
      in: ["butter"],
      text: "Butter it.",
    });
    const butter = nodeOf(sent, "butter");
    expect(butter?.kind === "use" ? (butter.bind ?? {}) : undefined).toEqual({});
  });

  test("deleting the last step hands its result to the step before it", async () => {
    const { user, save } = await open();
    await user.click(await button("Delete Step 2 (spread)"));
    expect((await save())?.implementation.outputs).toEqual({ out: { from: "brown" } });
  });

  test("a loop is listed under Problems and can't be saved", async () => {
    const { user, drag } = await open();
    await user.click(await button("Add a step"));
    expect((await button("Save")).disabled).toBe(false);
    await drag("Butter it.", "Toast the bread.");
    const problems = await part("Problems");
    expect(within(problems).getByText(/cycle among/)).toBeDefined();
    expect((await button("Save")).disabled).toBe(true);
    await user.click(await button("Undo"));
    expect((await button("Save")).disabled).toBe(false);
  });

  test("a problem the recipe already had doesn't stop a save", async () => {
    const version = versionOf([...NODES.slice(0, 2), { ...NODES[2], after: ["gone"] }, ...NODES.slice(3)]);
    const { user, save } = await open(version);
    await user.click(await button("Add a step"));
    expect(nodeOf(await save(), "step")).toBeDefined();
  });
});

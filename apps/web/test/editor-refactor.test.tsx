// Target: apps/web/test/editor-refactor.test.tsx
// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const HEAD = `sha-256:${"a".repeat(64)}`;
const version = Version.parse({
  format: "recipe-graph/2.0",
  implementation: {
    id: "toast",
    name: "Toast",
    params: {},
    produces: [{ port: "out", product: localReferenceId("p", "toast") }],
    nodes: [
      { id: "bread", kind: "input", product: localReferenceId("p", "bread"), qty: "2 {slice}" },
      {
        id: "butter",
        kind: "use",
        product: localReferenceId("p", "butter"),
        qty: "1 {recipe}",
        measured: "after",
        select: { implementation: "butter" },
      },
      {
        id: "soft",
        kind: "use",
        product: localReferenceId("p", "jam"),
        qty: "10 g",
        measured: "before",
        select: { buy: {} },
      },
      { id: "brown", kind: "op", technique: localReferenceId("t", "toast"), in: ["bread"], text: "Toast the bread." },
      {
        id: "spread",
        kind: "op",
        technique: localReferenceId("t", "spread"),
        in: ["brown", "butter", "soft"],
        text: "Butter it.",
      },
    ],
    outputs: { out: { from: "spread" } },
  },
  parents: [],
  lock: { butter: `sha-256:${"b".repeat(64)}` },
});

/** A fake API keeping the body of every extract and inline. */
function fake(status = 201) {
  const extracted: unknown[] = [];
  const inlined: unknown[] = [];
  const answer = (body: unknown) => (status === 201 ? json(body, 201) : json({ title: "No", status }, status));
  const routes: FakeApi = {
    "GET /api/v1/recipes/toast": () =>
      json({ ref: "toast", target: HEAD, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/toast/check": () => json({ issues: [], findings: [] }),
    "POST /api/v1/recipes/toast/extract": async (request) => {
      extracted.push(await request.json());
      return answer({ ref: "crisp", id: HEAD, seq: 2 });
    },
    "POST /api/v1/recipes/toast/inline": async (request) => {
      inlined.push(await request.json());
      return answer({ id: HEAD, seq: 2 });
    },
  };
  return { routes, extracted, inlined };
}

const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const tick = (id: string) => screen.findByRole<HTMLInputElement>("checkbox", { name: `Select ${id}` });
const nameBox = () => screen.findByRole<HTMLInputElement>("textbox", { name: "Name of the new recipe" });

async function open(status?: number) {
  const api = fake(status);
  const view = renderAt("/recipes/toast/edit", api.routes);
  await screen.findByRole("textbox", { name: "Step 1 (toast)" });
  return { ...api, ...view };
}

async function choose(view: Awaited<ReturnType<typeof open>>) {
  await view.user.click(await tick("Step 1 (toast)"));
  await view.user.type(await nameBox(), "Crisp toast");
}

describe("extracting from the editor", () => {
  test("needs a ticked node and a name", async () => {
    const view = await open();
    expect((await button("Extract")).disabled).toBe(true);
    await view.user.click(await tick("Step 1 (toast)"));
    expect((await button("Extract")).disabled).toBe(true);
    await view.user.type(await nameBox(), "Crisp toast");
    expect((await button("Extract")).disabled).toBe(false);
    await view.user.click(await tick("Step 1 (toast)"));
    expect((await button("Extract")).disabled).toBe(true);
  });

  test("sends the ticked nodes in the recipe's order with the name, then shows the recipe", async () => {
    const view = await open();
    await view.user.click(await tick("Step 2 (spread)"));
    await choose(view);
    await view.user.click(await button("Extract"));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/recipes/toast");
    });
    expect(view.extracted).toEqual([{ expected: HEAD, nodes: ["brown", "spread"], product: "Crisp toast" }]);
  });

  test.each([
    [422, "Those steps can't become a recipe of their own."],
    [409, "This recipe changed since you opened it. Reload to edit the new version."],
    [500, "Couldn't save. Try again."],
  ])("says why a %i failed and stays", async (status, message) => {
    const view = await open(status);
    await choose(view);
    await view.user.click(await button("Extract"));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(view.router.state.location.pathname).toBe("/recipes/toast/edit");
  });
});

describe("inlining from the editor", () => {
  test("is offered only on a use of a recipe", async () => {
    await open();
    const butter = await screen.findByRole("region", { name: "butter" });
    expect(within(butter).getByRole("button", { name: "Inline butter" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Inline soft" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Inline bread" })).toBeNull();
  });

  test("sends the node, then shows the recipe", async () => {
    const view = await open();
    await view.user.click(await button("Inline butter"));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/recipes/toast");
    });
    expect(view.inlined).toEqual([{ expected: HEAD, node: "butter" }]);
  });

  test("a successful inline leaves newer typing visible for recovery, even before blur", async () => {
    const pending = Promise.withResolvers<Response>();
    const view = renderAt("/recipes/toast/edit", {
      ...fake().routes,
      "POST /api/v1/recipes/toast/inline": () => pending.promise,
    });
    await view.user.click(await button("Inline butter"));
    const step = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Step 1 (toast)" });
    await view.user.type(step, " Well.");
    expect(step.value).toBe("Toast the bread. Well.");
    pending.resolve(json({ id: HEAD, seq: 2 }, 201));
    expect((await screen.findByRole("alert")).textContent).toContain("Copy your edits");
    expect(view.router.state.location.pathname).toBe("/recipes/toast/edit");
    expect(step.value).toBe("Toast the bread. Well.");
    await view.user.tab();
    expect((await button("Save")).disabled).toBe(true);
  });

  test("says when the sub-recipe can't be inlined", async () => {
    const view = await open(422);
    await view.user.click(await button("Inline butter"));
    expect((await screen.findByRole("alert")).textContent).toBe("That sub-recipe can't be inlined.");
  });
});

test("unsaved edits must be saved or undone before extracting or inlining", async () => {
  const view = await open();
  await choose(view);
  const step = await screen.findByRole("textbox", { name: "Step 1 (toast)" });
  await view.user.type(step, " Well.");
  await view.user.tab();
  expect((await button("Extract")).disabled).toBe(true);
  expect((await button("Inline butter")).disabled).toBe(true);
  await view.user.click(await button("Undo"));
  expect((await button("Inline butter")).disabled).toBe(false);
});

test("makes selected work optional only after choosing what continues", async () => {
  const { user } = await open();
  await user.click(await tick("Step 1 (toast)"));
  const apply = await button("Make selection optional");
  expect(apply.disabled).toBe(true);
  await user.selectOptions(screen.getByLabelText("When included"), "brown");
  await user.selectOptions(screen.getByLabelText("When omitted"), "=bread");
  await user.click(apply);
  expect(await tick("choice")).toBeTruthy();
});

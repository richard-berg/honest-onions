// @vitest-environment jsdom
import { Version, versionId } from "@honestonions/recipe-schema";
import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Schemas } from "../src/api/client.ts";
import { json, renderAt } from "./render.tsx";

const ref = "breakfast/toast";
const path = "/recipes/breakfast%2Ftoast";
const api = `/api/v1${path}`;
const version = Version.parse({
  format: "recipe-graph/1.0",
  implementation: {
    id: "toast",
    name: "Toast",
    maturity: "L2",
    params: {},
    produces: [{ port: "out", product: "toast" }],
    nodes: [
      {
        id: "bread",
        kind: "use",
        product: "bread",
        qty: "1 {slice}",
        measured: "before",
        select: { implementation: "bread" },
      },
      { id: "brown", kind: "op", technique: "toast", in: ["bread"], text: "Brown it." },
    ],
    outputs: { out: { from: "brown" } },
  },
  parents: [],
  lock: { bread: `sha-256:${"b".repeat(64)}` },
});
const target = versionId(version);
const head = { ref, target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z" };
const entry: Schemas["LibraryEntry"] = { ...head, title: "Toast", maturity: "L2" };
const view: Schemas["RecipeView"] = {
  ref,
  target,
  title: entry.title,
  maturity: entry.maturity,
  params: [],
  choices: [],
  card: "Toast",
  expanded: "Brown it.",
  shopping: [],
  issues: [],
  graph: { nodes: [], edges: [] },
};
const routes = {
  [`GET ${api}/view`]: () => json(view),
  [`GET ${api}`]: () => json({ ...head, version }),
  [`POST ${api}/check`]: () => json({ issues: [], findings: [] }),
};

const link = (name: string) => screen.findByRole("link", { name });
const button = (name: string) => screen.findByRole("button", { name });
const shown = () => screen.findByRole("heading", { name: "Toast", level: 1 });

test("a ref with a slash stays one segment from the library through editing and saving", async () => {
  const checked: Version[] = [];
  const saved: Version[] = [];
  const { user, router, requests } = renderAt("/library", {
    ...routes,
    "GET /api/v1/library": () => json({ recipes: [entry] }),
    [`POST ${api}/check`]: async (request) => {
      checked.push(Version.parse(await request.json()));
      return json({ issues: [], findings: [] });
    },
    [`POST ${api}/versions`]: async (request) => {
      const draft = Version.parse(await request.json());
      saved.push(draft);
      return json({ id: versionId(draft), seq: 2 }, 201);
    },
  });
  const toast = await link("Toast");
  expect(toast.getAttribute("href")).toBe(path);
  await user.click(toast);
  await shown();
  expect(router.state.location.pathname).toBe(path);
  expect(requests).toContain(`GET ${api}/view`);

  const edit = await link("Edit");
  expect(edit.getAttribute("href")).toBe(`${path}/edit`);
  await user.click(edit);
  const step = await screen.findByRole("textbox", { name: "Step brown" });
  expect(router.state.location.pathname).toBe(`${path}/edit`);
  expect(requests).toContain(`GET ${api}`);
  await user.type(step, " Slowly.");
  await user.tab();
  await user.click(await button("Save"));
  await shown();
  expect(router.state.location.pathname).toBe(path);

  expect(requests).toContain(`POST ${api}/check`);
  expect(requests.filter((request) => request.endsWith("/versions"))).toEqual([`POST ${api}/versions`]);
  for (const request of requests) {
    if (request.includes("/recipes/")) expect(request).toContain(api);
  }
  const [draft] = saved;
  expect(draft?.parents).toEqual([target]);
  expect(draft?.implementation.nodes.find((node) => node.id === "brown")).toMatchObject({ text: "Brown it. Slowly." });
  expect(checked).toContainEqual(draft);
});

test("reset clears the query and keeps the ref encoded in the address and decoded in the grocery request", async () => {
  const bodies: unknown[] = [];
  const invalid: Schemas["Problem"] = {
    type: "https://honestonions.org/problems/validation-failed",
    title: "Validation failed",
    status: 422,
    instance: "urn:uuid:10000000-0000-4000-8000-000000000001",
    errors: [{ pointer: "/query/param", code: "custom" }],
  };
  const { user, router } = renderAt(`${path}?param=slices%3Dbad`, {
    [`GET ${api}/view`]: (request) =>
      new URL(request.url).searchParams.has("param") ? json(invalid, invalid.status) : json(view),
    "POST /api/v1/grocery/from-recipe": async (request) => {
      bodies.push(await request.json());
      return json({ ids: [] } satisfies Schemas["AddedGroceryItems"], 201);
    },
  });
  const reset = await link("Reset");
  expect(reset.getAttribute("href")).toBe(path);
  await user.click(reset);
  await shown();
  expect(router.state.location).toMatchObject({ pathname: path, search: "" });
  await user.click(await button("Add to grocery list"));
  await screen.findByText("Added to your grocery list.");
  expect(bodies).toEqual([{ ref, params: {}, choose: {} }]);
});

test("an import links to a nested ref", async () => {
  const done: Schemas["Import"] = {
    id: "i1",
    status: "done",
    total: 1,
    imported: 1,
    duplicates: 0,
    failures: [],
    recipes: [{ ref, title: "Toast" }],
    error: null,
  };
  const { user } = renderAt("/import", {
    "POST /api/v1/imports/url": () => json({ id: done.id }, 202),
    [`GET /api/v1/imports/${done.id}`]: () => json(done),
  });
  await user.type(await screen.findByRole("textbox", { name: "Recipe page address" }), "https://example.com/toast");
  await user.click(await button("Import from web"));
  expect((await link("Toast")).getAttribute("href")).toBe(path);
});

test("a draft links to review and rejecting it returns to the nested recipe", async () => {
  const imported: Schemas["RecipeView"] = {
    ...view,
    target: `sha-256:${"a".repeat(64)}`,
    maturity: "L0",
    expanded: null,
    graph: null,
  };
  const draft = { ...version, parents: [imported.target] };
  const pending: Schemas["RecipeDraft"] = {
    ref,
    target: imported.target,
    draft: versionId(draft),
    version: draft,
    source: { id: "src-toast", url: null, ingredients: ["Bread"], directions: ["Brown it."] },
  };
  const missing: Schemas["Problem"] = {
    type: "https://honestonions.org/problems/not-found",
    title: "Not found",
    status: 404,
    instance: "urn:uuid:10000000-0000-4000-8000-000000000002",
  };
  let rejected = false;
  const { user, router, requests } = renderAt(path, {
    [`GET ${api}/view`]: () => json(imported),
    [`GET ${api}/draft`]: () => (rejected ? json(missing, missing.status) : json(pending)),
    [`POST ${api}/check`]: () => json({ issues: [], findings: [] }),
    [`DELETE ${api}/draft`]: () => {
      rejected = true;
      return new Response(null, { status: 204 });
    },
  });
  const review = await link("Review the draft");
  expect(review.getAttribute("href")).toBe(`${path}/review`);
  await user.click(review);
  await user.click(await button("Reject"));
  await shown();
  await button("Convert this recipe");
  expect(requests).toContain(`DELETE ${api}/draft`);
  expect(router.state.location.pathname).toBe(path);
});

test.each(["extract", "inline"])("%s returns to the nested parent recipe", async (action) => {
  const updated = { id: `sha-256:${"c".repeat(64)}`, seq: 2 };
  const { user, router, requests } = renderAt(`${path}/edit`, {
    ...routes,
    [`POST ${api}/extract`]: () => json({ ref: "crisp", ...updated } satisfies Schemas["ExtractedRecipe"], 201),
    [`POST ${api}/inline`]: () => json(updated, 201),
  });
  if (action === "extract") {
    await user.click(await screen.findByRole("checkbox", { name: "Select brown" }));
    await user.type(screen.getByRole("textbox", { name: "Name of the new recipe" }), "Crisp");
    await user.click(await button("Extract"));
  } else {
    await user.click(await button("Inline bread"));
  }
  await shown();
  expect(router.state.location.pathname).toBe(path);
  expect(requests).toContain(`POST ${api}/${action}`);
});

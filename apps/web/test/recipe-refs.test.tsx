// @vitest-environment jsdom
import { localReferenceId, Version, versionId } from "@honestonions/recipe-schema";
import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Schemas } from "../src/api/client.ts";
import { json, renderAt, type FakeApi } from "./render.tsx";

const ref = "breakfast/toast";
const path = "/recipes/breakfast%2Ftoast";
const api = `/api/v1${path}`;
const version = Version.parse({
  format: "recipe-graph/2.0",
  implementation: {
    id: "toast",
    name: "Toast",
    maturity: "L2",
    params: {},
    produces: [{ port: "out", product: localReferenceId("p", "toast") }],
    nodes: [
      {
        id: "bread",
        kind: "use",
        product: localReferenceId("p", "bread"),
        qty: "1 {slice}",
        measured: "before",
        select: { implementation: "bread" },
      },
      { id: "brown", kind: "op", technique: localReferenceId("t", "toast"), in: ["bread"], text: "Brown it." },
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
  const step = await screen.findByRole("textbox", { name: "Step 1 (toast)" });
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
  await screen.findByText("No items were added to your grocery list.");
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
    await user.click(await screen.findByRole("checkbox", { name: "Select Step 1 (toast)" }));
    await user.type(screen.getByRole("textbox", { name: "Name of the new recipe" }), "Crisp");
    await user.click(await button("Extract"));
  } else {
    await user.click(await button("Inline bread"));
  }
  await shown();
  expect(router.state.location.pathname).toBe(path);
  expect(requests).toContain(`POST ${api}/${action}`);
});

test("forks the displayed saved Version and opens a nested destination", async () => {
  const writes: unknown[] = [];
  const { user, router, requests } = renderAt(path, {
    ...routes,
    "GET /api/v1/forks/lineage": (request) => {
      expect(new URL(request.url).searchParams.get("fork")).toBe(ref);
      return json({ base: target, fork: { name: ref, target }, upstream: { name: "bread/toast", target } });
    },
    "POST /api/v1/forks": async (request) => {
      writes.push(await request.json());
      return json({ base: target, fork: { name: "my/toast", target }, upstream: { name: ref, target } }, 201);
    },
    "GET /api/v1/recipes/my%2Ftoast/view": () => json({ ...view, ref: "my/toast" }),
  });
  await shown();
  expect(requests.some((r) => r.includes("forks"))).toBe(false);
  await user.click(await button("Recipe forks"));
  expect((await link("bread/toast")).getAttribute("href")).toBe("/recipes/bread%2Ftoast");
  await user.type(screen.getByLabelText("New recipe ID"), "my/toast");
  await user.click(await button("Create fork"));
  await screen.findByText("my/toast");
  expect(router.state.location.pathname).toBe("/recipes/my%2Ftoast");
  expect(writes).toEqual([{ upstream: ref, expected: target, fork: "my/toast" }]);
  expect(screen.queryByLabelText("New recipe ID")).toBeNull();
});

test("refuses hidden draft refs and never retargets a stale fork request", async () => {
  let writes = 0;
  const { user, router } = renderAt(path, {
    ...routes,
    "GET /api/v1/forks/lineage": () => json({}, 404),
    "POST /api/v1/forks": () => {
      writes++;
      return json({}, 409);
    },
  });
  await user.click(await button("Recipe forks"));
  await screen.findByText("No recorded upstream recipe.");
  const input = screen.getByLabelText("New recipe ID");
  await user.type(input, "draft/toast");
  await user.click(await button("Create fork"));
  await screen.findByText(/outside draft/);
  expect(writes).toBe(0);
  await user.clear(input);
  await user.type(input, "other");
  await user.click(await button("Create fork"));
  await screen.findByText(/original changed/);
  expect(writes).toBe(1);
  expect(router.state.location.pathname).toBe(path);
});

test.each([
  { ...view, ref: "draft/toast" },
  { ...view, maturity: "L0" },
])("does not offer a fork of $ref at $maturity", async (data) => {
  const route = "/recipes/" + encodeURIComponent(data.ref);
  renderAt(route, { [`GET /api/v1${route}/view`]: () => json(data) });
  await shown();
  expect(screen.queryByRole("button", { name: "Recipe forks" })).toBeNull();
});

test("identifies same-title forks by recipe ID in the library", async () => {
  renderAt("/library", { "GET /api/v1/library": () => json({ recipes: [entry, { ...entry, ref: "weekend/toast" }] }) });
  expect((await link("Toast weekend/toast")).getAttribute("href")).toBe("/recipes/weekend%2Ftoast");
  expect((await link("Toast breakfast/toast")).getAttribute("href")).toBe(path);
});

test("a late fork response cannot navigate away from editing", async () => {
  const first = Promise.withResolvers<Response>();
  const { user, router } = renderAt(path, {
    ...routes,
    "GET /api/v1/forks/lineage": () => json({}, 404),
    "POST /api/v1/forks": () => first.promise,
  });
  await user.click(await button("Recipe forks"));
  await user.type(screen.getByLabelText("New recipe ID"), "other");
  await user.click(await button("Create fork"));
  await user.click(await link("Edit"));
  await screen.findByRole("textbox", { name: "Step 1 (toast)" });
  await act(async () => {
    first.resolve(json({ fork: { name: "other", target } }, 201));
    await first.promise;
  });
  expect(router.state.location.pathname).toBe(path + "/edit");
});

function edited(text: string) {
  return Version.parse({
    ...version,
    parents: [target],
    implementation: {
      ...version.implementation,
      nodes: version.implementation.nodes.map((node) => (node.kind === "op" ? { ...node, text } : node)),
    },
  });
}

async function previewFork(
  local: Version,
  upstream: Version,
  check?: FakeApi[string],
  recheck?: (origin: Schemas["ForkLineage"], request: Request) => Response | Promise<Response>,
) {
  const origin = {
    base: target,
    fork: { name: ref, target: versionId(local), seq: 1 },
    upstream: { name: "bread/toast", target: versionId(upstream), seq: 2 },
  };
  let loaded = false;
  const { user, requests } = renderAt(path, {
    ...(check && { [`POST ${api}/check`]: check }),
    [`GET ${api}/view`]: () => json({ ...view, target: origin.fork.target }),
    "GET /api/v1/forks/lineage": (request) => {
      if (loaded && recheck) return recheck(origin, request);
      loaded = true;
      return json(origin);
    },
    "GET /api/v1/forks/preview": (request) => {
      expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
        fork: ref,
        expected: origin.fork.target,
        upstream: origin.upstream.name,
        expectedUpstream: origin.upstream.target,
        base: target,
      });
      return json({
        review: {
          base: version,
          local,
          upstream,
          compatibility: { compatibility: "compatible", reasons: [] },
          uses: [],
          descendants: [],
          lineage: { ours: [], theirs: [] },
        },
      } satisfies Schemas["ForkPreview"]);
    },
  });
  await user.click(await button("Recipe forks"));
  await screen.findByRole("region", { name: "Upstream preview" });
  return { user, requests };
}

test("opening a changed fork compares both saved edits and dismisses the suggestion without a write", async () => {
  const { user, requests } = await previewFork(edited("Toast until golden."), edited("Toast both sides."));
  expect(screen.getByText("Merge conflicts")).toBeTruthy();
  expect(screen.getByText("Suggestion only")).toBeTruthy();
  expect(screen.queryByText("Preferred upstream")).toBeNull();
  expect(screen.getByText('"Brown it." → "Toast both sides."')).toBeTruthy();
  expect(screen.getByText('"Brown it." → "Toast until golden."')).toBeTruthy();
  const choice = screen.getByRole("combobox", { name: /brown.*text/ });
  const proposal = () => within(screen.getByRole("region", { name: "Proposed edits to this fork" }));
  expect(screen.queryByRole("region", { name: "Proposed edits to this fork" })).toBeNull();
  await user.selectOptions(choice, "Try upstream");
  expect(proposal().getByText('"Toast until golden." → "Toast both sides."')).toBeTruthy();
  await user.selectOptions(choice, "Keep local");
  expect(proposal().getByText("No recipe or Lock changes.")).toBeTruthy();
  await user.selectOptions(choice, "Leave unresolved");
  expect(screen.queryByRole("region", { name: "Proposed edits to this fork" })).toBeNull();
  await user.selectOptions(choice, "Try upstream");
  await user.click(await button("Dismiss preview"));
  await screen.findByText("Preview dismissed. No changes were applied.");
  await user.click(await button("Recipe forks"));
  await user.click(await button("Recipe forks"));
  await screen.findByRole("region", { name: "Upstream preview" });
  expect(screen.getByText("Merge conflicts")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Proposed edits to this fork" })).toBeNull();
  expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
});

const checkButton = () => screen.getByRole("button", { name: "Check combined recipe" });
const cleanCheck = "No issues or lint findings for this combined recipe and its Lock.";
const clean = { issues: [], findings: [], productNames: {} } satisfies Schemas["CheckedDraft"];

test("checks a trial pin and Lock on the fork ref with both saved heads as parents, without saving", async () => {
  const local = edited("Brown it.");
  local.meta = { message: "Local edit" };
  local.implementation.name = "Weekend toast";
  local.lock = { bread: `sha-256:${"c".repeat(64)}` };
  const upstream = edited("Toast both sides.");
  upstream.implementation.nodes = upstream.implementation.nodes.map((node) =>
    node.kind === "use" ? { ...node, select: { implementation: "sourdough" } } : node,
  );
  upstream.lock = { bread: `sha-256:${"d".repeat(64)}` };
  const checked: Version[] = [];
  const { user, requests } = await previewFork(local, upstream, async (request) => {
    checked.push(Version.parse(await request.json()));
    return json({
      ...clean,
      comparison: {
        compatibility: { compatibility: "breaking", reasons: [{ part: "allergens", at: "milk", reason: "Adds milk" }] },
        uses: [{ path: "brunch/toast", product: "Toast", parentId: "parent" }],
      },
    });
  });

  expect(screen.queryByRole("button", { name: "Check combined recipe" })).toBeNull();
  const choice = screen.getByRole("combobox", { name: /bread.*select/ });
  await user.selectOptions(choice, "Try upstream");
  expect(checked).toEqual([]);
  await user.click(checkButton());
  await screen.findByText(cleanCheck);
  expect(screen.queryByText(/still need validation/)).toBeNull();
  expect(screen.getByText("milk — Adds milk")).toBeTruthy();
  expect(screen.getByText("brunch/toast (Toast)")).toBeTruthy();
  const acknowledge = screen.getByRole("checkbox", { name: /acknowledge these breaking changes/ });
  await user.click(acknowledge);
  expect(screen.queryByText(/incomplete until/)).toBeNull();
  expect(checked).toEqual([
    {
      format: local.format,
      implementation: { ...upstream.implementation, name: local.implementation.name },
      lock: upstream.lock,
      parents: [versionId(local), versionId(upstream)],
    },
  ]);
  await user.selectOptions(choice, "Keep local");
  expect(screen.queryByRole("checkbox", { name: /acknowledge/ })).toBeNull();
  expect(screen.queryByText(cleanCheck)).toBeNull();
  expect(screen.getByText(/still need validation/)).toBeTruthy();
  expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([`POST ${api}/check`]);
});

test.each(["fork", "upstream", "upstream sequence", "base"])(
  "a changed %s invalidates a clean combined recipe check",
  async (change) => {
    const { user, requests } = await previewFork(
      version,
      edited("Toast both sides."),
      () => json(clean),
      (origin) => {
        const current = structuredClone(origin);
        const other = versionId(edited("Toast longer."));
        if (change === "upstream sequence") current.upstream.seq = 4;
        else if (change === "base") current.base = other;
        else if (change === "fork") current.fork.target = other;
        else current.upstream.target = other;
        return json(current);
      },
    );
    await user.click(checkButton());
    await screen.findByText(/Reload to check the latest recipes/);
    expect(screen.queryByText(cleanCheck)).toBeNull();
    expect(screen.queryByRole("region", { name: "Proposed edits to this fork" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check combined recipe" })).toBeNull();
    expect(requests.slice(-2)).toEqual([`POST ${api}/check`, "GET /api/v1/forks/lineage"]);
  },
);

test("a failed lineage recheck hides the result and a pending retry stops on dismissal", async () => {
  const pending = Promise.withResolvers<Response>();
  const signals: AbortSignal[] = [];
  const { user } = await previewFork(
    version,
    edited("Toast both sides."),
    () => json(clean),
    (_origin, request) => {
      signals.push(request.signal);
      return signals.length === 1 ? json({}, 403) : pending.promise;
    },
  );
  await user.click(checkButton());
  await screen.findByText(/Couldn’t check the combined recipe/);
  expect(screen.queryByText(cleanCheck)).toBeNull();
  await user.click(checkButton());
  await user.click(await button("Dismiss preview"));
  expect(signals[1]?.aborted).toBe(true);
  await act(async () => {
    pending.resolve(json({}));
    await pending.promise;
  });
  expect(screen.queryByText(/Reload to check the latest recipes/)).toBeNull();
});

test("a late check cannot replace issues or lint findings for a different choice or outlive dismissal", async () => {
  const first = Promise.withResolvers<Response>();
  const last = Promise.withResolvers<Response>();
  const signals: AbortSignal[] = [];
  const { user, requests } = await previewFork(
    edited("Toast until golden."),
    edited("Toast both sides."),
    (request) => {
      signals.push(request.signal);
      if (signals.length === 1) return first.promise;
      if (signals.length === 3) return last.promise;
      return json({
        issues: ["Missing locked bread."],
        productNames: {},
        findings: [
          { severity: "error", rule: "double-use", at: "toast/bread", message: "This slice was used twice." },
          { severity: "warning", rule: "split-overdraw", at: "toast/brown", message: "Check the amount." },
        ],
      } satisfies Schemas["CheckedDraft"]);
    },
  );
  const choice = screen.getByRole("combobox", { name: /brown.*text/ });
  await user.selectOptions(choice, "Try upstream");
  await user.click(checkButton());
  expect(checkButton().hasAttribute("disabled")).toBe(true);
  await user.selectOptions(choice, "Keep local");
  expect(signals[0]?.aborted).toBe(true);
  await user.click(checkButton());
  await screen.findByText("Missing locked bread.");
  await act(async () => {
    first.resolve(json(clean));
    await first.promise;
  });
  expect(screen.getByText("Missing locked bread.")).toBeTruthy();
  expect(screen.getByText(/error.*double-use.*toast\/bread.*used twice/i)).toBeTruthy();
  expect(screen.getByText(/warning.*split-overdraw.*toast\/brown.*Check the amount/i)).toBeTruthy();
  expect(screen.queryByText(cleanCheck)).toBeNull();
  await user.selectOptions(choice, "Try upstream");
  expect(screen.queryByText("Missing locked bread.")).toBeNull();
  await user.click(checkButton());
  await user.click(await button("Dismiss preview"));
  expect(signals[2]?.aborted).toBe(true);
  await act(async () => {
    last.resolve(json(clean));
    await last.promise;
  });
  expect(screen.queryByText(cleanCheck)).toBeNull();
  expect(requests.filter((request) => !request.startsWith("GET "))).toEqual(Array(3).fill(`POST ${api}/check`));
});

test("a conflict-free preview can retry failed checks and shows warnings separately from a clean result", async () => {
  let count = 0;
  const { user } = await previewFork(version, edited("Toast both sides."), () => {
    count++;
    if (count === 1) return json({ errors: [{ pointer: "/body/lock", code: "invalid_type" }] }, 422);
    if (count === 2) throw new Error("offline");
    if (count === 3) return json({ issues: [] });
    if (count === 4)
      return json({
        ...clean,
        findings: [{ severity: "warning", rule: "split-overdraw", at: "toast/brown", message: "Check the amount." }],
      });
    return json(clean);
  });
  expect(count).toBe(0);
  await user.click(checkButton());
  await screen.findByText(/\/body\/lock.*invalid_type/);
  for (const _ of [2, 3]) {
    await user.click(checkButton());
    await screen.findByText(/Couldn’t check the combined recipe/);
    expect(screen.queryByText(cleanCheck)).toBeNull();
  }
  await user.click(checkButton());
  await screen.findByText(/warning.*Check the amount/i);
  expect(screen.queryByText(cleanCheck)).toBeNull();
  await user.click(checkButton());
  await screen.findByText(cleanCheck);
  expect(screen.queryByText(/Check the amount/)).toBeNull();
});

test.each(["moved", "hidden", "local only"])("a %s fork does not request a preview", async (condition) => {
  const original = versionId({ ...version, meta: { message: "original" } });
  const { user, requests } = renderAt(path, {
    ...routes,
    "GET /api/v1/forks/lineage": () =>
      json({
        base: condition === "local only" ? original : target,
        fork: { name: ref, target: condition === "moved" ? original : target },
        upstream: { name: condition === "hidden" ? "draft/hidden" : "bread/toast", target: original },
      }),
  });
  await user.click(await button("Recipe forks"));
  if (condition === "local only") await link("bread/toast");
  else await screen.findByText(/Reload before comparing/);
  expect(screen.queryByText("draft/hidden")).toBeNull();
  expect(requests).not.toContain("GET /api/v1/forks/preview");
});

test("a stale upstream preview is unavailable and cannot change the recipe", async () => {
  const { user, requests } = renderAt(path, {
    ...routes,
    "GET /api/v1/forks/lineage": () =>
      json({
        base: target,
        fork: { name: ref, target },
        upstream: { name: "bread/toast", target: versionId({ ...version, parents: [target] }) },
      }),
    "GET /api/v1/forks/preview": () => json({}, 409),
  });
  await user.click(await button("Recipe forks"));
  await screen.findByText(/Reload to check the latest recipes/);
  expect(screen.queryByRole("region", { name: "Upstream preview" })).toBeNull();
  expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
});

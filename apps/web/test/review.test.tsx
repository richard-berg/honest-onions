// Target: apps/web/test/review.test.tsx
// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const HEAD = `sha-256:${"a".repeat(64)}`;
const DRAFT = `sha-256:${"b".repeat(64)}`;
const spans = (...where: string[]) => ({ spans: where.map((at) => `src-toast ${at}`) });
const version = Version.parse({
  format: "recipe-graph/2.0",
  implementation: {
    id: "toast",
    name: "Toast",
    params: {},
    produces: [{ port: "out", product: localReferenceId("p", "toast") }],
    nodes: [
      {
        id: "bread",
        kind: "input",
        product: localReferenceId("p", "bread"),
        qty: "2 {slice}",
        provenance: spans("ingredient 1"),
      },
      {
        id: "butter",
        kind: "input",
        product: localReferenceId("p", "butter"),
        qty: "10 g",
        provenance: spans("ingredient 2"),
      },
      {
        id: "warm",
        kind: "op",
        technique: localReferenceId("t", "preheat"),
        text: "Heat the grill.",
        provenance: { inferred: true },
      },
      {
        id: "brown",
        kind: "op",
        technique: localReferenceId("t", "toast"),
        in: ["bread"],
        after: ["warm"],
        text: "Toast the bread.",
        provenance: spans("step 1"),
      },
      {
        id: "spread",
        kind: "op",
        technique: localReferenceId("t", "spread"),
        in: ["brown", "butter"],
        text: "Butter it.",
        provenance: spans("step 2", "ingredient 2"),
      },
      {
        id: "melt",
        kind: "op",
        technique: localReferenceId("t", "melt"),
        in: ["butter"],
        text: "Melt the rest.",
        provenance: spans("step 3"),
      },
    ],
    outputs: { out: { from: "spread" } },
  },
  parents: [HEAD],
  lock: {},
});
const pending = {
  ref: "toast",
  target: HEAD,
  draft: DRAFT,
  version,
  source: {
    id: "src-toast",
    url: "https://example.com/toast",
    ingredients: ["two slices of bread", "a knob of butter"],
    directions: ["Brown the bread.", "Spread it.", "Melt what is left."],
  },
};

type Sent = ReturnType<typeof Version.parse>;
interface Checked {
  issues: string[];
  findings: { rule: string; severity: "error" | "warning"; at: string; message: string }[];
}

/** A fake API for the review screen, keeping every draft it was asked to check or save, and each rejection. */
function fake(options: { check?: Checked; saveStatus?: number; rejectStatus?: number; missing?: boolean } = {}) {
  const checked: Sent[] = [];
  const saved: Sent[] = [];
  const rejected: (string | null)[] = [];
  const routes: FakeApi = {
    "GET /api/v1/recipes/toast/draft": () =>
      options.missing === true ? json({ title: "Not found", status: 404 }, 404) : json(pending),
    "DELETE /api/v1/recipes/toast/draft": (request) => {
      rejected.push(new URL(request.url).searchParams.get("expected"));
      const status = options.rejectStatus ?? 204;
      return status === 204 ? new Response(null, { status }) : json({ title: "No", status }, status);
    },
    "POST /api/v1/recipes/toast/check": async (request) => {
      checked.push(Version.parse(await request.json()));
      return json(options.check ?? { issues: [], findings: [] });
    },
    "POST /api/v1/recipes/toast/versions": async (request) => {
      saved.push(Version.parse(await request.json()));
      const status = options.saveStatus ?? 201;
      return status === 201 ? json({ id: DRAFT, seq: 2 }, 201) : json({ title: "No", status }, status);
    },
    "GET /api/v1/products": () =>
      json({ products: [{ id: localReferenceId("p", "rye-bread"), slug: "rye-bread", name: "Rye bread" }] }),
  };
  return { routes, checked, saved, rejected };
}

const box = (name: string) => screen.findByRole<HTMLInputElement | HTMLTextAreaElement>("textbox", { name });
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const part = (id: string) => screen.findByRole("region", { name: id });
const lines = (name: "Source ingredients" | "Source directions") =>
  within(screen.getByRole("list", { name })).getAllByRole("listitem");
/** The source lines marked as the selected node's. */
const marked = () =>
  [...lines("Source ingredients"), ...lines("Source directions")]
    .filter((line) => line.matches('.review-source [aria-current="true"]'))
    .map((line) => line.textContent);
const nodeOf = (draft: Sent | undefined, id: string) => draft?.implementation.nodes.find((node) => node.id === id);

async function open(options: Parameters<typeof fake>[0] = {}) {
  const api = fake(options);
  const view = renderAt("/recipes/toast/review", api.routes);
  await box("Step 2 (toast)");
  const edit = async (name: string, text: string) => {
    const field = await box(name);
    await view.user.clear(field);
    await view.user.type(field, text.replace(/[{[]/g, "$&$&"));
    await view.user.tab();
  };
  return { ...api, ...view, edit };
}

describe("the review screen", () => {
  test("shows the source text beside the draft, with a link to where it came from", async () => {
    await open();
    await screen.findByRole("heading", { level: 1, name: "Review draft" });
    expect(lines("Source ingredients").map((li) => li.textContent)).toEqual(pending.source.ingredients);
    expect(lines("Source directions").map((li) => li.textContent)).toEqual(pending.source.directions);
    expect(screen.getByRole("link", { name: "Original page" }).getAttribute("href")).toBe(pending.source.url);
    expect((await box("Step 3 (spread)")).value).toBe("Butter it.");
    expect(marked()).toEqual([]);
  });

  test("selecting a node highlights the source lines it cites", async () => {
    const { user } = await open();
    const spread = await button("Show source for Step 3 (spread)");
    await user.click(spread);
    expect(spread.getAttribute("aria-pressed")).toBe("true");
    expect(marked()).toEqual(["a knob of butter", "Spread it."]);
    await user.click(await button("Show source for bread"));
    expect(marked()).toEqual(["two slices of bread"]);
    expect(spread.getAttribute("aria-pressed")).toBe("false");
  });

  test("marks what the conversion added that the source does not say", async () => {
    await open();
    expect((await part("Step 1 (preheat)")).textContent).toContain("Added by the conversion");
    expect((await part("Step 2 (toast)")).textContent).not.toContain("Added by the conversion");
  });

  test("highlights the edges where the same food is carried on or shared", async () => {
    await open();
    const graph = await screen.findByRole("group", { name: "The draft's graph" });
    const identity = [...graph.querySelectorAll('path[data-identity="true"]')]
      .map((path) => `${path.getAttribute("data-from") ?? ""} > ${path.getAttribute("data-to") ?? ""}`)
      .sort();
    // brown (a step) into spread (a later step), and butter drawn by two steps. Not the input used once,
    // and not the order-only `after` edge.
    expect(identity).toEqual(["brown > spread", "butter > melt", "butter > spread"]);
    expect(graph.querySelectorAll("path[data-from]")).toHaveLength(5);
  });

  test("shows the recipe lint findings on their nodes", async () => {
    const message = "toast/brown: the bread has no time";
    await open({
      check: { issues: [], findings: [{ rule: "time", severity: "warning", at: "toast/brown", message }] },
    });
    await waitFor(async () => {
      expect((await part("Step 2 (toast)")).textContent).toContain(message);
    });
  });

  test("offers no extract or inline, which act on the recipe rather than the draft", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "Extract" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  test("accept saves the draft as it stands, on top of the recipe's head, then shows the recipe", async () => {
    const { user, saved, router } = await open();
    const accept = await button("Accept");
    expect(accept.disabled).toBe(false);
    await user.click(accept);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/recipes/toast");
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.parents).toEqual([HEAD]);
    expect(saved[0]?.implementation).toEqual(version.implementation);
  });

  test("accept saves the reviewer's edits", async () => {
    const { user, saved, edit, checked } = await open();
    await edit("Step 2 (toast)", "Toast it well.");
    await user.click(await screen.findByRole("button", { name: "Advanced amount for butter" }));
    await edit("Amount of butter", "20 g");
    await user.click(await button("Accept"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(nodeOf(saved[0], "brown")).toMatchObject({ text: "Toast it well." });
    expect(nodeOf(saved[0], "butter")).toMatchObject({ qty: "20 g" });
    expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "20 g" });
  });

  test("an amount the format refuses blocks accept", async () => {
    const { edit } = await open();
    await edit("Amount of butter", "lots");
    expect((await button("Accept")).disabled).toBe(true);
  });

  test("a recipe that moved on while it was reviewed says so", async () => {
    const { user, router } = await open({ saveStatus: 409 });
    await user.click(await button("Accept"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This recipe changed since you opened it. Reload to edit the new version.",
    );
    expect(router.state.location.pathname).toBe("/recipes/toast/review");
  });

  test("reject discards only the draft originally opened, even after edits, and saves nothing", async () => {
    const { user, saved, rejected, router, edit } = await open();
    await edit("Step 2 (toast)", "Toast it well.");
    await user.click(await button("Reject"));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/recipes/toast");
    });
    expect(rejected).toEqual([DRAFT]);
    expect(saved).toEqual([]);
  });

  test.each([404, 409])("a stale rejection (%i) prompts a reload and stays on the review", async (rejectStatus) => {
    const { user, router } = await open({ rejectStatus });
    await user.click(await button("Reject"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This draft is out of date. Reload to check for a new draft.",
    );
    expect(router.state.location.pathname).toBe("/recipes/toast/review");
  });

  test("a reject that fails says so and stays", async () => {
    const { user, router } = await open({ rejectStatus: 500 });
    await user.click(await button("Reject"));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't reject the draft. Try again.");
    expect(router.state.location.pathname).toBe("/recipes/toast/review");
  });

  test("says when no draft is waiting", async () => {
    renderAt("/recipes/toast/review", fake({ missing: true }).routes);
    expect((await screen.findByRole("alert")).textContent).toBe("No draft is waiting for review.");
  });
});

// Target: apps/web/test/editor.test.tsx
// @vitest-environment jsdom
import { Version } from "@honestonions/recipe-schema";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const HEAD = `sha-256:${"a".repeat(64)}`;
const CHILD = `sha-256:${"b".repeat(64)}`;
const version = Version.parse({
  format: "recipe-graph/0-draft",
  implementation: {
    id: "toast",
    name: "Toast",
    params: {},
    produces: [{ port: "out", product: "toast" }],
    nodes: [
      { id: "bread", kind: "input", product: "bread", qty: "2 {slice}" },
      { id: "butter", kind: "use", product: "butter", qty: "10 g", measured: "before", select: { buy: {} } },
      { id: "brown", kind: "op", technique: "toast", in: ["bread"], text: "Toast the bread." },
      { id: "spread", kind: "op", technique: "spread", in: ["brown", "butter"], text: "Butter it." },
    ],
    outputs: { out: { from: "spread" } },
  },
  parents: [],
  lock: { butter: CHILD },
  meta: { author: "someone", message: "first" },
});

type Sent = ReturnType<typeof Version.parse>;
interface Checked {
  issues: string[];
  findings: { rule: string; severity: "error" | "warning"; at: string; message: string }[];
}
const CLEAN: Checked = { issues: [], findings: [] };

/** A fake API for the editor, keeping every draft it was asked to check or save. */
function fake(options: { check?: (draft: Sent) => Checked; saveStatus?: number } = {}) {
  const checked: Sent[] = [];
  const saved: Sent[] = [];
  const queries: string[] = [];
  const routes: FakeApi = {
    "GET /api/v1/recipes/toast": () =>
      json({ ref: "toast", target: HEAD, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/toast/check": async (request) => {
      const draft = Version.parse(await request.json());
      checked.push(draft);
      return json(options.check?.(draft) ?? CLEAN);
    },
    "POST /api/v1/recipes/toast/versions": async (request) => {
      saved.push(Version.parse(await request.json()));
      const status = options.saveStatus ?? 201;
      return status === 201 ? json({ id: CHILD, seq: 2 }, 201) : json({ title: "No", status }, status);
    },
    "GET /api/v1/products": (request) => {
      queries.push(new URL(request.url).searchParams.get("q") ?? "");
      return json({ products: [{ id: "rye-bread", name: "Rye bread" }] });
    },
  };
  return { routes, checked, saved, queries };
}

const box = (name: string) => screen.findByRole<HTMLInputElement | HTMLTextAreaElement>("textbox", { name });
const part = (id: string) => screen.findByRole("region", { name: id });
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const nodeOf = (draft: Sent | undefined, id: string) => draft?.implementation.nodes.find((node) => node.id === id);

async function open(options: Parameters<typeof fake>[0] = {}) {
  const api = fake(options);
  const view = renderAt("/recipes/toast/edit", api.routes);
  await box("Step brown");
  /** Replaces a box's text and leaves it, which commits the edit. */
  const edit = async (name: string, text: string) => {
    const field = await box(name);
    await view.user.clear(field);
    await view.user.type(field, text.replace(/[{[]/g, "$&$&"));
    await view.user.tab();
  };
  return { ...api, ...view, edit };
}

describe("the editor", () => {
  test("is linked from the recipe's page", async () => {
    renderAt("/recipes/toast", {
      "GET /api/v1/recipes/toast/view": () =>
        json({
          ref: "toast",
          target: HEAD,
          title: "Toast",
          maturity: "L2",
          params: [],
          choices: [],
          card: "the card",
          expanded: null,
          shopping: [],
          issues: [],
          graph: null,
        }),
    });
    const link = await screen.findByRole("link", { name: "Edit" });
    expect(link.getAttribute("href")).toBe("/recipes/toast/edit");
  });

  test("shows each step's words and each ingredient's amount in boxes", async () => {
    await open();
    expect((await box("Step brown")).value).toBe("Toast the bread.");
    expect((await box("Step spread")).value).toBe("Butter it.");
    expect((await box("Amount of bread")).value).toBe("2 {slice}");
    expect((await box("Amount of butter")).value).toBe("10 g");
    expect((await button("Save")).disabled).toBe(true);
    expect((await button("Undo")).disabled).toBe(true);
  });

  test("says so when the recipe isn't there", async () => {
    renderAt("/recipes/toast/edit");
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't find that recipe.");
  });

  test("lints every change and shows a finding with its step and the rest under Problems", async () => {
    const { edit, checked } = await open({
      check: (draft) => {
        const brown = draft.implementation.nodes.find((node) => node.id === "brown");
        return brown?.kind === "op" && brown.text === "Char it."
          ? {
              issues: ["something about the whole recipe"],
              findings: [
                { rule: "r1", severity: "warning", at: "toast/brown", message: "brown is vague" },
                { rule: "r2", severity: "error", at: "toast/spread.out", message: "spread has no time" },
              ],
            }
          : CLEAN;
      },
    });
    await edit("Step brown", "Char it.");
    await waitFor(async () => {
      expect((await part("brown")).textContent).toContain("brown is vague");
    });
    expect((await part("spread")).textContent).toContain("spread has no time");
    expect((await part("brown")).textContent).not.toContain("spread has no time");
    expect((await part("Problems")).textContent).toContain("something about the whole recipe");
    expect(nodeOf(checked.at(-1), "brown")).toMatchObject({ text: "Char it." });
    expect(checked.at(-1)?.parents).toEqual([HEAD]);

    await edit("Step brown", "Toast it.");
    await waitFor(async () => {
      expect((await part("brown")).textContent).not.toContain("brown is vague");
    });
    expect(screen.queryByText("something about the whole recipe")).toBeNull();
  });

  test.each(["3 {slice}", "2-3 {slice}", "~1/2 [cup_us]"])("takes the amount %s", async (amount) => {
    const { edit, checked } = await open();
    await edit("Amount of bread", amount);
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ qty: amount });
    });
    expect(within(await part("bread")).queryByRole("alert")).toBeNull();
  });

  test.each(["two slices", "2/4 {slice}", "0.5 g"])("refuses the amount %s", async (amount) => {
    const { edit, checked } = await open();
    await edit("Amount of bread", amount);
    expect(within(await part("bread")).getByRole("alert").textContent).toBe("That isn't a quantity we understand.");
    expect((await box("Amount of bread")).value).toBe(amount);
    expect((await button("Save")).disabled).toBe(true);
    for (const draft of checked) expect(nodeOf(draft, "bread")).toMatchObject({ qty: "2 {slice}" });
  });

  test("stays unable to save while one amount is wrong, even after another edit", async () => {
    const { edit } = await open();
    await edit("Amount of bread", "lots");
    await edit("Step brown", "Char it.");
    expect((await button("Save")).disabled).toBe(true);
    await edit("Amount of bread", "4 {slice}");
    expect((await button("Save")).disabled).toBe(false);
  });

  test("searches Products and puts the one picked on the ingredient", async () => {
    const { edit, user, queries, checked, saved } = await open();
    await edit("Search products for bread", "rye");
    await user.click(await within(await part("bread")).findByRole("button", { name: "Rye bread" }));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ product: "rye-bread" });
    });
    expect(queries.at(-1)).toBe("rye");
    expect((await part("bread")).textContent).toContain("rye-bread");
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(nodeOf(saved[0], "bread")).toMatchObject({ product: "rye-bread", qty: "2 {slice}" });
  });

  test("undoes one change at a time", async () => {
    const { edit, user } = await open();
    await edit("Step brown", "Char it.");
    await edit("Amount of bread", "4 {slice}");
    await user.click(await button("Undo"));
    expect((await box("Amount of bread")).value).toBe("2 {slice}");
    expect((await box("Step brown")).value).toBe("Char it.");
    await user.click(await button("Undo"));
    expect((await box("Step brown")).value).toBe("Toast the bread.");
    expect((await button("Undo")).disabled).toBe(true);
    expect((await button("Save")).disabled).toBe(true);
  });

  test("saves a new Version on top of the head, then shows the recipe", async () => {
    const { edit, user, saved, router } = await open();
    await edit("Step brown", "Char it.");
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/recipes/toast");
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.parents).toEqual([HEAD]);
    expect(saved[0]?.lock).toEqual({ butter: CHILD });
    expect(saved[0]?.meta).toBeUndefined();
    expect(nodeOf(saved[0], "brown")).toMatchObject({ text: "Char it." });
    expect(nodeOf(saved[0], "bread")).toMatchObject({ qty: "2 {slice}" });
  });

  test.each([
    [409, "This recipe changed since you opened it. Reload to edit the new version."],
    [500, "Couldn't save. Try again."],
  ])("keeps the edits when saving answers %i", async (saveStatus, message) => {
    const { edit, user, router } = await open({ saveStatus });
    await edit("Step brown", "Char it.");
    await user.click(await button("Save"));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(router.state.location.pathname).toBe("/recipes/toast/edit");
    expect((await box("Step brown")).value).toBe("Char it.");
  });
});

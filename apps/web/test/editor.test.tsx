// Target: apps/web/test/editor.test.tsx
// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { withAmount, withNode } from "../src/ui/draft.ts";
import { json, renderAt, type FakeApi } from "./render.tsx";

const HEAD = `sha-256:${"a".repeat(64)}`;
const CHILD = `sha-256:${"b".repeat(64)}`;
const garlic = { id: localReferenceId("p", "garlic"), slug: "garlic", name: "garlic" };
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
        qty: "10 g",
        measured: "before",
        select: { buy: {} },
      },
      { id: "brown", kind: "op", technique: localReferenceId("t", "toast"), in: ["bread"], text: "Toast the bread." },
      {
        id: "spread",
        kind: "op",
        technique: localReferenceId("t", "spread"),
        in: ["brown", "butter"],
        text: "Butter it.",
      },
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
function fake(options: { head?: Sent; check?: (draft: Sent) => Checked; saveStatus?: number } = {}) {
  const checked: Sent[] = [];
  const saved: Sent[] = [];
  const queries: string[] = [];
  const routes: FakeApi = {
    "GET /api/v1/recipes/toast": () =>
      json({
        ref: "toast",
        target: HEAD,
        seq: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        version: options.head ?? version,
      }),
    "POST /api/v1/recipes/toast/check": async (request) => {
      const draft = Version.parse(await request.json());
      checked.push(draft);
      return json({
        productNames: { [localReferenceId("p", "bread")]: "Sourdough loaf" },
        ...(options.check?.(draft) ?? CLEAN),
      });
    },
    "POST /api/v1/recipes/toast/versions": async (request) => {
      saved.push(Version.parse(await request.json()));
      const status = options.saveStatus ?? 201;
      return status === 201 ? json({ id: CHILD, seq: 2 }, 201) : json({ title: "No", status }, status);
    },
    "GET /api/v1/products": (request) => {
      const query = new URL(request.url).searchParams.get("q") ?? "";
      queries.push(query);
      if (query === garlic.slug) return json({ products: [garlic] });
      return json({ products: [{ id: localReferenceId("p", "rye-bread"), slug: "rye-bread", name: "Rye bread" }] });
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
  await box("Step 1 (toast)");
  /** Replaces a box's text and leaves it, which commits the edit. */
  const edit = async (name: string, text: string) => {
    const field = await box(name);
    await view.user.clear(field);
    await view.user.type(field, text.replace(/[{[]/g, "$&$&"));
    await view.user.tab();
  };
  const advanced = async (id: string) => view.user.click(await button(`Advanced amount for ${id}`));
  return { ...api, ...view, edit, advanced };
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
    const { advanced } = await open();
    expect((await box("Step 1 (toast)")).value).toBe("Toast the bread.");
    expect((await box("Step 2 (spread)")).value).toBe("Butter it.");
    expect((await box("Amount of bread")).value).toBe("2");
    expect(screen.getByRole<HTMLOptionElement>("option", { name: "slice (count)" }).selected).toBe(true);
    await advanced("bread");
    await advanced("butter");
    expect((await box("Amount of bread")).value).toBe("2 {slice}");
    expect((await box("Amount of butter")).value).toBe("10 g");
    expect((await button("Save")).disabled).toBe(true);
    expect((await button("Undo")).disabled).toBe(true);
  });

  test("saves everyday measures on ingredients and uses as exact amounts", async () => {
    const { edit, user, checked, saved } = await open();
    await edit("Amount of bread", "1 1/2");
    await edit("Amount of butter", "0.33");
    const unit = screen.getByRole("combobox", { name: "Unit for butter" });
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "US cup" }));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "33/100 [cup_us]" });
    });
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "cup (metric)" }));
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(nodeOf(saved[0], "bread")).toMatchObject({ qty: "3/2 {slice}" });
    expect(nodeOf(saved[0], "butter")).toMatchObject({ qty: "33/100 [cup_m]" });
  });

  test("Simple creates a first named count from a plain name and keeps it with its Product", async () => {
    const { user, edit, saved } = await open();
    await user.type(await box("New ingredient"), "garlic");
    await user.click(await button("Add garlic"));
    await edit("Amount of garlic", "1 1/2");
    const unit = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for garlic" });
    expect(within(unit()).queryByRole("option", { name: "clove (count)" })).toBeNull();
    expect([...unit().options].at(-1)?.textContent).toBe("New named count…");
    await user.selectOptions(unit(), "New named count…");
    expect(document.activeElement).toBe(await box("Count name for garlic"));
    expect((await button("Save")).disabled).toBe(true);
    await user.keyboard("clove{Enter}");
    expect(document.activeElement).toBe(unit());
    expect(unit().selectedOptions[0]?.textContent).toBe("clove (count)");
    expect(within(await part("bread")).queryByRole("option", { name: "clove (count)" })).toBeNull();
    await user.clear(await box("New ingredient"));
    await user.type(await box("New ingredient"), "garlic");
    await user.click(await button("Add garlic"));
    const other = screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for garlic-2" });
    expect(other.value).toBe("");
    expect(within(other).getByRole("option", { name: "clove (count)" })).toBeDefined();
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(nodeOf(saved[0], "garlic")).toMatchObject({ qty: "3/2 {clove}" });
    expect(nodeOf(saved[0], "garlic-2")).toMatchObject({ qty: "1" });
  });

  test("a count name can be corrected or cancelled without committing a partial unit", async () => {
    const { user, edit, checked } = await open();
    await edit("Amount of bread", "3");
    const unit = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for butter" });
    await user.selectOptions(unit(), "New named count…");
    const name = await box("Count name for butter");
    await user.keyboard("a pat{Enter}");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe(within(await part("butter")).getByRole("alert").id);
    expect((await button("Save")).disabled).toBe(true);
    expect((await button("Advanced amount for butter")).disabled).toBe(true);
    await user.clear(name);
    await user.type(name, "pat");
    expect(name.getAttribute("aria-invalid")).toBe("false");
    await user.click(await button("Cancel count for butter"));
    expect(document.activeElement).toBe(unit());
    expect(unit().value).toBe("g");
    expect(within(unit()).queryByRole("option", { name: "pat (count)" })).toBeNull();
    expect((await button("Save")).disabled).toBe(false);
    await user.selectOptions(unit(), "New named count…");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(unit());
    expect(checked).toHaveLength(2);
    await user.click(await button("Undo"));
    expect((await box("Amount of bread")).value).toBe("2");
    expect((await button("Undo")).disabled).toBe(true);
  });

  test("deleting an ingredient clears only its own unfinished count before its ID is reused", async () => {
    const { user, edit } = await open();
    const addGarlic = async () => {
      await edit("New ingredient", "garlic");
      await user.click(await button("Add garlic"));
    };
    const unit = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for garlic" });
    await addGarlic();
    await user.selectOptions(unit(), "New named count…");
    await user.keyboard("clove");
    await edit("Amount of bread", "1/0");
    await user.click(await button("Delete garlic"));
    expect((await button("Save")).disabled).toBe(true);
    await edit("Amount of bread", "2");
    expect((await button("Save")).disabled).toBe(false);

    await addGarlic();
    expect((await box("Amount of garlic")).value).toBe("1");
    expect(unit().disabled).toBe(false);
    expect(within(await part("garlic")).queryByRole("alert")).toBeNull();
    expect((await button("Save")).disabled).toBe(false);
    await user.click(await button("Undo"));
    expect(screen.queryByRole("region", { name: "garlic" })).toBeNull();
    await user.click(await button("Undo"));
    expect(unit().value).toBe("");
    expect(unit().disabled).toBe(false);
  });

  test("switching Products clears the unfinished count name", async () => {
    const { user, edit, checked } = await open();
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for butter" }), "New named count…");
    await user.keyboard("stick");
    await edit("Search products for butter", "rye");
    await user.click(await button("Rye bread"));
    expect((await box("Count name for butter")).value).toBe("");
    await user.click(await button("Cancel count for butter"));
    expect(within(await part("butter")).queryByRole("option", { name: "stick (count)" })).toBeNull();
    expect(nodeOf(checked.at(-1), "butter")).toMatchObject({
      product: localReferenceId("p", "rye-bread"),
      qty: "10 g",
    });
  });

  test("a second garlic input can reuse cloves in Simple without offering them for other Products", async () => {
    const head = withNode(version, { id: "garlic", kind: "input", product: garlic.id, qty: "1 {clove}" });
    const { user, edit, saved } = await open({ head });
    await user.type(await box("New ingredient"), "garlic");
    await user.click(await button("Add garlic"));
    const unit = screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for garlic-2" });
    expect(unit.value).toBe("");
    expect(within(unit).queryByRole("option", { name: "slice (count)" })).toBeNull();
    expect(within(await part("butter")).queryByRole("option", { name: "clove (count)" })).toBeNull();
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "clove (count)" }));
    await edit("Amount of garlic-2", "1 1/2");
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(nodeOf(saved[0], "garlic")).toMatchObject({ qty: "1 {clove}" });
    expect(nodeOf(saved[0], "garlic-2")).toMatchObject({ product: garlic.id, qty: "3/2 {clove}" });
  });

  test("other inputs offer a named count only while the draft uses it for that Product", async () => {
    const head = withNode(version, { id: "extra", kind: "input", product: localReferenceId("p", "butter"), qty: "1" });
    const { advanced, edit, user } = await open({ head });
    const unit = () => screen.getByRole("combobox", { name: "Unit for extra" });
    const pat = () => within(unit()).queryByRole("option", { name: "pat (count)" });
    await user.selectOptions(unit(), "[cup_us]");
    expect((await button("Save")).disabled).toBe(false);
    await advanced("butter");
    await edit("Amount of butter", "1/0 {pat}");
    expect(pat()).toBeNull();
    expect((await button("Save")).disabled).toBe(true);
    await edit("Amount of butter", "1 {pat}");
    expect((await button("Save")).disabled).toBe(false);
    expect(pat()).not.toBeNull();
    await user.selectOptions(unit(), "g");
    await edit("Amount of butter", "10 g");
    expect(pat()).toBeNull();
    await user.click(await button("Undo"));
    expect(pat()).not.toBeNull();
  });

  test("a named unit entered in Advanced can be selected again after editing in grams", async () => {
    const { advanced, edit, user, checked } = await open();
    await advanced("butter");
    await edit("Amount of butter", "2 {stick}");
    await user.click(await button("Simple amount for butter"));
    const unit = screen.getByRole("combobox", { name: "Unit for butter" });
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "g" }));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "2 g" });
    });
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "stick (count)" }));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "2 {stick}" });
    });
    expect(within(await part("bread")).queryByRole("option", { name: "stick (count)" })).toBeNull();
  });

  test("a named unit stays available only for its own Product after switching to count", async () => {
    const { edit, user, checked } = await open();
    const unit = screen.getByRole("combobox", { name: "Unit for bread" });
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "Count" }));
    expect(within(unit).getByRole("option", { name: "slice (count)" })).toBeDefined();
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ qty: "2" });
    });
    await edit("Search products for bread", "rye");
    await user.click(await within(await part("bread")).findByRole("button", { name: "Rye bread" }));
    expect(within(unit).queryByRole("option", { name: "slice (count)" })).toBeNull();
  });

  test("a bad number stays editable without changing the unit or the draft", async () => {
    const { edit, checked, user } = await open();
    await edit("Amount of butter", "½");
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "1/2 g" });
    });
    await edit("Amount of bread", "1/0");
    const amount = await box("Amount of bread");
    expect(amount.value).toBe("1/0");
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect((await button("Save")).disabled).toBe(true);
    expect((await button("Advanced amount for bread")).disabled).toBe(true);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for bread" }).disabled).toBe(true);
    for (const draft of checked) expect(nodeOf(draft, "bread")).toMatchObject({ qty: "2 {slice}" });

    await edit("Amount of bread", "2.0");
    expect((await button("Save")).disabled).toBe(false);
    await user.click(await button("Undo"));
    expect((await box("Amount of butter")).value).toBe("10");
    expect((await button("Undo")).disabled).toBe(true);
  });

  test("switching amount views by keyboard focuses the new amount and only edits enter undo history", async () => {
    const { user, checked } = await open();
    (await button("Advanced amount for butter")).focus();
    await user.keyboard("{Enter}");
    const expression = await box("Amount of butter");
    expect(document.activeElement).toBe(expression);
    expect(expression.value).toBe("10 g");

    await user.keyboard("2 g + 1/16 g{Tab}");
    expect(document.activeElement).toBe(await button("Simple amount for butter"));
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(await box("Amount 1 of butter"));
    expect((await box("Amount 1 of butter")).value).toBe("2");
    expect((await box("Amount 2 of butter")).value).toBe("1/16");
    await user.keyboard("0.33{Tab}");
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Unit 1 for butter" }));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "33/100 g + 1/16 g" });
    });

    const undo = await button("Undo");
    undo.focus();
    await user.keyboard("{Enter}");
    expect((await box("Amount 1 of butter")).value).toBe("2");
    expect((await box("Amount 2 of butter")).value).toBe("1/16");
    await user.keyboard("{Enter}");
    expect((await box("Amount of butter")).value).toBe("10");
    expect(undo.disabled).toBe(true);
  });

  test("switching views preserves exact measures and their order without creating undo steps", async () => {
    const { advanced, edit, user, checked } = await open();
    await advanced("butter");
    await edit("Amount of butter", "1/16 [tsp_us]");
    await user.click(await button("Simple amount for butter"));
    expect((await box("Amount of butter")).value).toBe("1/16");
    await advanced("butter");
    await edit("Amount of butter", "1 [cup_us] + 1 [tbs_us]");
    expect((await button("Simple amount for butter")).disabled).toBe(false);
    await user.click(await button("Simple amount for butter"));
    expect((await box("Amount 1 of butter")).value).toBe("1");
    expect((await box("Amount 2 of butter")).value).toBe("1");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit 1 for butter" }).value).toBe("[cup_us]");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit 2 for butter" }).value).toBe("[tbs_us]");
    await advanced("butter");
    expect((await box("Amount of butter")).value).toBe("1 [cup_us] + 1 [tbs_us]");
    await user.click(await button("Undo"));
    expect((await box("Amount of butter")).value).toBe("1/16");
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "1/16 [tsp_us]" });
    });
  });

  test("adds, removes and saves exact measures without writing an expression", async () => {
    const { edit, user, saved } = await open();
    await edit("Amount of butter", "1");
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit for butter" }), "[cup_us]");
    await user.click(await button("Add measure for butter"));
    expect(document.activeElement).toBe(await box("Amount 2 of butter"));
    const second = screen.getByRole("combobox", { name: "Unit 2 for butter" });
    await user.selectOptions(second, within(second).getByRole("option", { name: "US tbsp" }));
    await edit("Amount 2 of butter", "0.33");
    await user.click(await button("Add measure for butter"));
    await edit("Amount 3 of butter", "1/16");
    await user.click(await button("Remove measure 2 for butter"));
    expect(document.activeElement).toBe(await box("Amount 2 of butter"));
    expect((await box("Amount 2 of butter")).value).toBe("1/16");
    await user.click(await button("Remove measure 1 for butter"));
    expect((await box("Amount of butter")).value).toBe("1/16");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for butter" }).value).toBe("[tbs_us]");
    await user.click(await button("Undo"));
    expect((await box("Amount 1 of butter")).value).toBe("1");
    expect((await box("Amount 2 of butter")).value).toBe("1/16");
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(nodeOf(saved[0], "butter")).toMatchObject({ qty: "1 [cup_us] + 1/16 [tbs_us]" });
    });
  });

  test("an invalid measure keeps sibling edits pending until the whole amount is valid", async () => {
    const { edit, user, checked } = await open();
    await user.click(await button("Add measure for bread"));
    await edit("Amount 2 of bread", "1/0");
    await edit("Amount 1 of bread", "1 1/2");
    expect((await box("Amount 2 of bread")).value).toBe("1/0");
    expect((await box("Amount 2 of bread")).getAttribute("aria-invalid")).toBe("true");
    expect((await button("Save")).disabled).toBe(true);
    expect((await button("Add measure for bread")).disabled).toBe(true);
    expect((await button("Remove measure 1 for bread")).disabled).toBe(true);
    expect((await button("Advanced amount for bread")).disabled).toBe(true);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit 1 for bread" }).disabled).toBe(true);
    expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ qty: "2 {slice} + 1 {slice}" });
    await edit("Amount 2 of bread", "0.33");
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ qty: "3/2 {slice} + 33/100 {slice}" });
    });
    expect((await button("Save")).disabled).toBe(false);
  });

  test("creates a range and an approximate bound on ordinary measures without writing an expression", async () => {
    const { edit, user, saved } = await open();
    const type = screen.getByRole("combobox", { name: "Amount type for bread" });
    await user.selectOptions(type, "Range");
    expect(document.activeElement).toBe(await box("Maximum of bread"));
    expect((await box("Minimum of bread")).value).toBe("2");
    await user.keyboard("2 1/2{Tab}");
    await user.selectOptions(screen.getByRole("combobox", { name: "Amount type for butter" }), "At least");
    await user.selectOptions(screen.getByRole("combobox", { name: "Precision of butter" }), "Approximate");
    await edit("Amount of butter", "0.33");
    const unit = screen.getByRole("combobox", { name: "Unit for butter" });
    await user.selectOptions(unit, within(unit).getByRole("option", { name: "cup (metric)" }));
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    const [bread, butter, ...steps] = version.implementation.nodes;
    expect(saved[0]?.implementation).toEqual({
      ...version.implementation,
      nodes: [{ ...bread, qty: "2-5/2 {slice}" }, { ...butter, qty: "~>=33/100 [cup_m]" }, ...steps],
    });
    expect(saved[0]?.lock).toEqual(version.lock);
  });

  test("keeps both ends of an unfinished range and its sibling edits out of the draft until valid", async () => {
    const head = withAmount(version, "butter", "1 [cup_us] + ~1/16-1/3 [tbs_us]");
    const { edit, user, checked, advanced } = await open({ head });
    const low = await box("Minimum 2 of butter");
    const high = await box("Maximum 2 of butter");
    expect(low.value).toBe("1/16");
    expect(high.value).toBe("⅓");
    await edit("Minimum 2 of butter", "⅓");
    const error = within(await part("butter")).getByRole("alert");
    expect(error.textContent).toContain("greater than");
    expect(high.getAttribute("aria-describedby")).toBe(error.id);
    await edit("Minimum 2 of butter", "½");
    expect(low.getAttribute("aria-invalid")).toBe("true");
    await edit("Maximum 2 of butter", "1/0");
    await edit("Amount 1 of butter", "1½");
    expect(low.value).toBe("½");
    expect(high.value).toBe("1/0");
    expect(high.getAttribute("aria-invalid")).toBe("true");
    expect((await button("Save")).disabled).toBe(true);
    expect((await button("Advanced amount for butter")).disabled).toBe(true);
    expect((await button("Undo")).disabled).toBe(true);
    expect(checked).toHaveLength(1);
    await edit("Maximum 2 of butter", "0.66");
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: "3/2 [cup_us] + ~1/2-33/50 [tbs_us]" });
    });
    expect((await button("Save")).disabled).toBe(false);
    await advanced("butter");
    expect((await box("Amount of butter")).value).toBe("3/2 [cup_us] + ~1/2-33/50 [tbs_us]");
    await user.click(await button("Undo"));
    expect((await box("Maximum 2 of butter")).value).toBe("⅓");
    expect((await button("Undo")).disabled).toBe(true);
  });

  test("a new range waits for a second number and can be cancelled without making up a limit", async () => {
    const { user, checked } = await open({ head: withAmount(version, "bread", "<=5/2 {slice}") });
    const type = screen.getByRole<HTMLSelectElement>("combobox", { name: "Amount type for bread" });
    expect(type.selectedOptions[0]?.textContent).toBe("At most");
    await user.selectOptions(type, "Range");
    expect(document.activeElement).toBe(await box("Minimum of bread"));
    expect((await box("Minimum of bread")).value).toBe("");
    expect((await box("Maximum of bread")).value).toBe("2½");
    expect(within(await part("bread")).queryByRole("alert")).toBeNull();
    await user.tab();
    expect((await box("Minimum of bread")).getAttribute("aria-invalid")).toBe("true");
    await user.selectOptions(type, "At most");
    expect((await box("Amount of bread")).value).toBe("2½");
    expect((await button("Undo")).disabled).toBe(true);
    expect((await button("Advanced amount for bread")).disabled).toBe(false);
    await user.selectOptions(type, "Range");
    await user.keyboard("1{Tab}");
    await user.selectOptions(type, "At most");
    await user.click(await button("Add measure for bread"));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ qty: "<=5/2 {slice} + 1 {slice}" });
    });
  });

  test.each([
    ["1 g + 2-3 g", "Range", false],
    ["1 g + ~2 g", "Single value", true],
    ["1 g + >=2 g", "At least", false],
    ["1 g + ~<=2 g", "At most", true],
  ] as const)("round-trips %s through Simple with its qualifiers intact", async (amount, kind, approximate) => {
    const { advanced, edit, user, checked } = await open();
    await advanced("butter");
    await edit("Amount of butter", amount);
    expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: amount });
    await user.click(await button("Simple amount for butter"));
    const type = screen.getByRole<HTMLSelectElement>("combobox", { name: "Amount type 2 for butter" });
    expect(type.selectedOptions[0]?.textContent).toBe(kind);
    const precision = screen.getByRole<HTMLSelectElement>("combobox", { name: "Precision 2 of butter" });
    expect(precision.selectedOptions[0]?.textContent).toBe(approximate ? "Approximate" : "Exact");
    await advanced("butter");
    expect((await box("Amount of butter")).value).toBe(amount);
    await user.click(await button("Undo"));
    expect((await box("Amount of butter")).value).toBe("10");
  });

  test.each(["1 g + 2-3 min", "1 g + ~2 %", "1 g + >=2 Cel", "1 g + 2 g per {guest}", "1 h + 2 min"])(
    "keeps %s intact in Advanced when a measure cannot be edited as a number and unit",
    async (amount) => {
      const { advanced, edit, checked } = await open();
      await advanced("butter");
      await edit("Amount of butter", amount);
      expect((await button("Simple amount for butter")).disabled).toBe(true);
      expect((await box("Amount of butter")).value).toBe(amount);
      expect(nodeOf(checked.at(-1), "butter")).toMatchObject({ qty: amount });
    },
  );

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
    await edit("Step 1 (toast)", "Char it.");
    await waitFor(async () => {
      expect((await part("Step 1 (toast)")).textContent).toContain("brown is vague");
    });
    expect((await part("Step 2 (spread)")).textContent).toContain("spread has no time");
    expect((await part("Step 1 (toast)")).textContent).not.toContain("spread has no time");
    expect((await part("Problems")).textContent).toContain("something about the whole recipe");
    expect(nodeOf(checked.at(-1), "brown")).toMatchObject({ text: "Char it." });
    expect(checked.at(-1)?.parents).toEqual([HEAD]);

    await edit("Step 1 (toast)", "Toast it.");
    await waitFor(async () => {
      expect((await part("Step 1 (toast)")).textContent).not.toContain("brown is vague");
    });
    expect(screen.queryByText("something about the whole recipe")).toBeNull();
  });

  test.each(["3 {slice}", "2-3 {slice}", "~1/2 [cup_us]"])("takes the amount %s", async (amount) => {
    const { edit, checked, advanced } = await open();
    await advanced("bread");
    await edit("Amount of bread", amount);
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ qty: amount });
    });
    expect(within(await part("bread")).queryByRole("alert")).toBeNull();
  });

  test.each(["two slices", "2/4 {slice}", "0.5 g"])("refuses the amount %s", async (amount) => {
    const { edit, checked, advanced } = await open();
    await advanced("bread");
    await edit("Amount of bread", amount);
    expect(within(await part("bread")).getByRole("alert").textContent).toBe("That isn't a quantity we understand.");
    expect((await box("Amount of bread")).value).toBe(amount);
    expect((await button("Save")).disabled).toBe(true);
    for (const draft of checked) expect(nodeOf(draft, "bread")).toMatchObject({ qty: "2 {slice}" });
  });

  test("stays unable to save while one amount is wrong, even after another edit", async () => {
    const { edit, advanced } = await open();
    await advanced("bread");
    await edit("Amount of bread", "lots");
    await edit("Step 1 (toast)", "Char it.");
    expect((await button("Save")).disabled).toBe(true);
    await edit("Amount of bread", "4 {slice}");
    expect((await button("Save")).disabled).toBe(false);
  });

  test("searches Products and puts the one picked on the ingredient", async () => {
    const { edit, user, queries, checked, saved } = await open();
    expect(await within(await part("bread")).findByText("Sourdough loaf")).toBeDefined();
    await edit("Search products for bread", "rye");
    await user.click(await within(await part("bread")).findByRole("button", { name: "Rye bread" }));
    await waitFor(() => {
      expect(nodeOf(checked.at(-1), "bread")).toMatchObject({ product: localReferenceId("p", "rye-bread") });
    });
    expect(queries.at(-1)).toBe("rye");
    expect((await part("bread")).textContent).toContain("Rye bread");
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(nodeOf(saved[0], "bread")).toMatchObject({ product: localReferenceId("p", "rye-bread"), qty: "2 {slice}" });
  });

  test("undoes one change at a time", async () => {
    const { edit, user, advanced } = await open();
    await edit("Step 1 (toast)", "Char it.");
    await advanced("bread");
    await edit("Amount of bread", "4 {slice}");
    await user.click(await button("Undo"));
    await advanced("bread");
    expect((await box("Amount of bread")).value).toBe("2 {slice}");
    expect((await box("Step 1 (toast)")).value).toBe("Char it.");
    await user.click(await button("Undo"));
    expect((await box("Step 1 (toast)")).value).toBe("Toast the bread.");
    expect((await button("Undo")).disabled).toBe(true);
    expect((await button("Save")).disabled).toBe(true);
  });

  async function savingToast() {
    const pending = Promise.withResolvers<Response>();
    const view = renderAt("/recipes/toast/edit", {
      ...fake().routes,
      "POST /api/v1/recipes/toast/versions": () => pending.promise,
    });
    await view.user.click(await button("Add a step"));
    await view.user.click(await button("Save"));
    expect(view.requests).toContain("POST /api/v1/recipes/toast/versions");
    return { ...view, pending };
  }

  test("locks the submitted draft until a refused save returns it for editing", async () => {
    const { pending, user } = await savingToast();
    const step = await box("Step 1 (toast)");
    expect(step.matches(":disabled")).toBe(true);
    expect((await button("Undo")).matches(":disabled")).toBe(true);
    expect((await button("Add a step")).matches(":disabled")).toBe(true);

    const graph = await part("Recipe graph");
    const source = within(graph).getByRole("button", { name: "Butter it." });
    const target = within(graph).getByRole("button", { name: "New step" });
    const connect = () =>
      user.pointer([{ keys: "[MouseLeft>]", target: source }, { target }, { keys: "[/MouseLeft]", target }]);
    const connection = () => graph.querySelector('[data-from="spread"][data-to="step"]');
    await connect();
    expect(connection()).toBeNull();

    pending.resolve(json({ status: 409 }, 409));
    await screen.findByRole("alert");
    expect(step.matches(":disabled")).toBe(false);
    expect((await button("Undo")).matches(":disabled")).toBe(false);
    await connect();
    expect(connection()).not.toBeNull();
  });

  test("a late save cannot take the cook away from a reopened editor", async () => {
    const { pending, router, user } = await savingToast();
    await act(() => router.navigate("/library"));
    await act(() => router.navigate(-1));
    const step = await box("Step 1 (toast)");
    await user.type(step, " Again.");
    await act(async () => {
      pending.resolve(json({ id: CHILD, seq: 2 }, 201));
      await pending.promise;
    });
    expect(router.state.location.pathname).toBe("/recipes/toast/edit");
    expect((await box("Step 1 (toast)")).value).toBe("Toast the bread. Again.");
  });

  test("saves a new Version on top of the head, then shows the recipe", async () => {
    const { edit, user, saved, router } = await open();
    await edit("Step 1 (toast)", "Char it.");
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
    await edit("Step 1 (toast)", "Char it.");
    await user.click(await button("Save"));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(router.state.location.pathname).toBe("/recipes/toast/edit");
    expect((await box("Step 1 (toast)")).value).toBe("Char it.");
  });
});

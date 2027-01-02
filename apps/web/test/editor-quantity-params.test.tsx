// @vitest-environment jsdom
import { isNamedUnit, localReferenceId, UNITS, Version } from "@honestonions/recipe-schema";
import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { withAmount } from "../src/ui/draft.ts";
import { json, renderAt } from "./render.tsx";

const version = Version.parse({
  format: "recipe-graph/2.0",
  implementation: {
    id: "soup",
    params: {
      texture: { kind: "state", default: "smooth" },
      amount: { kind: "quantity", default: "250 g" },
    },
    produces: [{ port: "out", product: localReferenceId("p", "soup") }],
    nodes: [
      { id: "peas", kind: "input", product: localReferenceId("p", "peas"), qty: "100 g" },
      {
        id: "broth",
        kind: "use",
        product: localReferenceId("p", "broth"),
        qty: "200 g",
        measured: "after",
        select: { buy: {} },
      },
      { id: "mix", kind: "op", technique: localReferenceId("t", "mix"), text: "Mix.", in: ["peas", "broth"] },
    ],
    outputs: { out: { from: "mix" } },
  },
  parents: [],
  lock: {},
});

function open(head = version, saved: Version[] = []) {
  const target = `sha-256:${"a".repeat(64)}`;
  return renderAt("/recipes/soup/edit", {
    "GET /api/v1/recipes/soup": () =>
      json({ ref: "soup", target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version: head }),
    "POST /api/v1/recipes/soup/check": () => json({ issues: [], findings: [] }),
    "POST /api/v1/recipes/soup/versions": async (request) => {
      saved.push(Version.parse(await request.json()));
      return json({ id: `sha-256:${"b".repeat(64)}`, seq: 2 }, 201);
    },
  });
}

function menu() {
  const draft = structuredClone(version);
  draft.implementation.params.guests = { kind: "scale", default: "4 {guest}" };
  draft.implementation.params.bowls = { kind: "quantity", default: "2 {bowl}" };
  return draft;
}

function perBatchVersion() {
  const draft = menu();
  const impl = draft.implementation;
  impl.equipment = { box: { type: localReferenceId("e", "container") } };
  impl.nodes.push({
    id: "liner",
    kind: "input",
    product: localReferenceId("p", "liner"),
    qty: "1",
    scaling: "fixed",
    per_batch: "box",
  });
  const mix = impl.nodes.find((node) => node.kind === "op")!;
  mix.in?.push("liner");
  mix.uses = ["box"];
  return draft;
}

test("shows the batch slot and preserves it when editing the amount", async () => {
  const draft = perBatchVersion();
  open(draft);
  expect(await screen.findByText("Amount per box batch")).toBeDefined();
  const edited = withAmount(draft, "liner", "2");
  expect(Version.parse(edited).implementation.nodes.at(-1)).toMatchObject({
    qty: "2",
    scaling: "fixed",
    per_batch: "box",
  });
});

test.each([
  ["Range", "~1-2"],
  ["At least", "~>=1"],
  ["At most", "~<=1"],
])("preserves the batch slot and fixed scaling after editing a %s in Simple", async (kind, qty) => {
  const saved: Version[] = [];
  const { user } = open(perBatchVersion(), saved);
  const type = await screen.findByRole("combobox", { name: "Amount type for liner" });
  await user.selectOptions(type, kind);
  if (kind === "Range") await user.keyboard("2{Tab}");
  await user.selectOptions(screen.getByRole("combobox", { name: "Precision of liner" }), "Approximate");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(saved).toHaveLength(1);
  });
  expect(saved[0]?.implementation.nodes.at(-1)).toMatchObject({ qty, scaling: "fixed", per_batch: "box" });
});

test("Simple edits a length per batch and keeps its exact range and fixed slot", async () => {
  const saved: Version[] = [];
  const { user } = open(withAmount(perBatchVersion(), "liner", "~9/16-5/8 [in_i]"), saved);
  const unit = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Unit for liner" });
  expect(unit.selectedOptions[0]?.textContent).toBe("inch");
  const choices = [...unit.options].map((option) => option.value);
  for (const { code, dimension } of UNITS.values()) {
    expect(choices.includes(code)).toBe(["mass", "volume", "length"].includes(dimension));
  }
  expect(screen.queryByRole("combobox", { name: "Amount basis for liner" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add measure for liner" })).toBeNull();
  await user.selectOptions(unit, "cm");
  await user.click(screen.getByRole("button", { name: "Advanced amount for liner" }));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Amount of liner" }).value).toBe("~9/16-5/8 cm");
  await user.click(screen.getByRole("button", { name: "Simple amount for liner" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(saved).toHaveLength(1);
  });
  expect(saved[0]?.implementation.nodes.at(-1)).toMatchObject({
    qty: "~9/16-5/8 cm",
    scaling: "fixed",
    per_batch: "box",
  });
});

test("naming one measure of a rate preserves the other measures, qualifiers and basis", async () => {
  const saved: Version[] = [];
  const { user } = open(withAmount(menu(), "broth", "~1/16-1/8 [cup_us] + <=1/3 g per {guest}"), saved);
  const unit = await screen.findByRole("combobox", { name: "Unit 2 for broth" });
  await user.selectOptions(unit, "New named count…");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Minimum 1 of broth" }).disabled).toBe(true);
  await user.type(screen.getByRole("textbox", { name: "Count name 2 for broth" }), "half-cube");
  await user.click(screen.getByRole("button", { name: "Use count 2 for broth" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(saved).toHaveLength(1);
  });
  expect(saved[0]?.implementation.nodes[1]).toMatchObject({
    qty: "~1/16-1/8 [cup_us] + <=1/3 {half-cube} per {guest}",
    measured: "after",
    select: { buy: {} },
  });
});

test("a batch input can reuse counts from supported rate measures but keeps its fixed basis", async () => {
  const draft = perBatchVersion();
  const product = localReferenceId("p", "liner");
  draft.implementation.nodes.push(
    {
      id: "extra",
      kind: "use",
      product,
      qty: "1 g + 1 {sheet} + 1/2 {sheet} per {guest}",
      measured: "after",
      select: { buy: {} },
    },
    { id: "unsupported", kind: "input", product, qty: "1 {box} per {missing}" },
    { id: "mixed", kind: "input", product, qty: "1 {roll} + 1 min" },
    { id: "linked", kind: "input", product, qty: "$bowls" },
  );
  const saved: Version[] = [];
  const { user } = open(draft, saved);
  const unit = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Unit for liner" });
  const counts = () => [...unit.options].map((option) => option.value).filter(isNamedUnit);
  expect(counts()).toEqual(["{sheet}"]);
  await user.selectOptions(unit, "{sheet}");
  expect(counts()).toEqual(["{sheet}"]);
  expect(screen.queryByRole("combobox", { name: "Amount basis for liner" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add measure for liner" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(saved).toHaveLength(1);
  });
  expect(saved[0]?.implementation.nodes.find((node) => node.id === "liner")).toMatchObject({
    qty: "1 {sheet}",
    scaling: "fixed",
    per_batch: "box",
  });
});

test("a batch rate takes one measure and an unsupported compound in Advanced can be corrected", async () => {
  const { user } = open(perBatchVersion());
  await screen.findByText("Amount per box batch");
  expect(screen.queryByRole("combobox", { name: "Amount basis for liner" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add measure for liner" })).toBeNull();
  expect(screen.getByRole("button", { name: "Add measure for peas" })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Advanced amount for liner" }));
  const amount = screen.getByRole("textbox", { name: "Amount of liner" });
  await user.clear(amount);
  await user.type(amount, "1 + 1/2");
  await user.tab();
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("one measure per batch");
  await user.clear(amount);
  await user.type(amount, "3/2");
  await user.tab();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(save.disabled).toBe(false);
});

test("opening and leaving an existing quantity reference preserves the expression", async () => {
  const { user } = open(withAmount(version, "peas", "$amount"));
  const basis = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Amount basis for peas" });
  expect(basis.selectedOptions[0]?.textContent).toBe("Use amount (default 250 g)");
  expect(screen.queryByRole("textbox", { name: "Amount of peas" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Unit for peas" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Advanced amount for peas" }));
  const amount = screen.getByRole<HTMLInputElement>("textbox", { name: "Amount of peas" });
  expect(amount.value).toBe("$amount");
  await user.click(amount);
  await user.tab();
  await user.click(screen.getByRole("button", { name: "Simple amount for peas" }));
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Amount basis for peas" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo" }).disabled).toBe(true);
});

test("a rate applies to every measure and keeps its exact units and qualifiers across edits", async () => {
  const saved: Version[] = [];
  const original = "~1/16-1/8 [cup_us] + <=1/3 {pinch} per {guest}";
  const { user } = open(withAmount(menu(), "broth", original), saved);
  const basis = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Amount basis for broth" });
  await screen.findByRole("textbox", { name: "Minimum 1 of broth" });
  expect(basis().selectedOptions[0]?.textContent).toBe("Per guest");
  await user.click(screen.getByRole("button", { name: "Advanced amount for broth" }));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Amount of broth" }).value).toBe(original);
  await user.click(screen.getByRole("button", { name: "Simple amount for broth" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Undo" }).disabled).toBe(true);
  await user.selectOptions(basis(), "Whole recipe");
  await user.click(screen.getByRole("button", { name: "Advanced amount for broth" }));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Amount of broth" }).value).toBe(
    "~1/16-1/8 [cup_us] + <=1/3 {pinch}",
  );
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(basis().selectedOptions[0]?.textContent).toBe("Per guest");
  await user.selectOptions(basis(), "Per bowl");
  const minimum = screen.getByRole<HTMLInputElement>("textbox", { name: "Minimum 1 of broth" });
  await user.clear(minimum);
  await user.type(minimum, "1/0");
  await user.tab();
  expect(minimum.value).toBe("1/0");
  expect(basis().disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  await user.clear(minimum);
  await user.type(minimum, "0.05");
  await user.tab();
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(saved).toHaveLength(1);
  });
  expect(saved[0]?.implementation.nodes[1]).toMatchObject({
    qty: "~1/20-1/8 [cup_us] + <=1/3 {pinch} per {bowl}",
    measured: "after",
    select: { buy: {} },
  });
});

test("creates rates and references and starts a literal amount from the exact parameter default", async () => {
  const saved: Version[] = [];
  const draft = menu();
  draft.implementation.params.amount = { kind: "quantity", default: "1/16 [cup_m]" };
  const { user } = open(draft, saved);
  const peas = await screen.findByRole("combobox", { name: "Amount basis for peas" });
  await user.selectOptions(peas, "Per guest");
  const broth = screen.getByRole("combobox", { name: "Amount basis for broth" });
  await user.selectOptions(broth, "$guests");
  expect(screen.queryByRole("button", { name: "Add measure for broth" })).toBeNull();
  await user.selectOptions(broth, "$amount");
  await user.selectOptions(broth, "Whole recipe");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Amount of broth" }).value).toBe("1/16");
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Unit for broth" }).value).toBe("[cup_m]");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Amount basis for broth" }).value).toBe("$amount");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(saved).toHaveLength(1);
  });
  expect(saved[0]?.implementation.nodes[0]).toMatchObject({ qty: "100 g per {guest}" });
  expect(saved[0]?.implementation.nodes[1]).toMatchObject({ qty: "$amount" });
  expect(saved[0]?.implementation.params).toEqual(draft.implementation.params);
});

test("offers each declared named rate unit once and only supported quantity or scale references", async () => {
  const draft = menu();
  Object.assign(draft.implementation.params, {
    adults: { kind: "quantity", default: "3 {guest}" },
    mix: { kind: "quantity", default: "1 {scoop} + 1 g" },
    broken: { kind: "scale", default: "four {person}" },
    timer: { kind: "quantity", default: "1 min" },
    "invalid-name": { kind: "quantity", default: "1 g" },
    texture: { kind: "state", default: "1 {smooth}" },
  });
  open(draft);
  const basis = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Amount basis for peas" });
  expect([...basis.options].map((option) => option.value)).toEqual([
    "",
    "{guest}",
    "{bowl}",
    "$amount",
    "$guests",
    "$bowls",
    "$adults",
    "$mix",
  ]);
});

test.each(["1 min per {guest}", "1 g per {diner}", "$missing", "$texture"])(
  "keeps %s intact in Advanced when the amount cannot be offered in Simple",
  async (qty) => {
    open(withAmount(menu(), "peas", qty));
    expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "Amount of peas" })).value).toBe(qty);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Simple amount for peas" }).disabled).toBe(true);
  },
);

test.each(["peas", "broth"])("a new state reference in the amount of %s blocks saving until corrected", async (id) => {
  const { user, requests } = open();
  await user.click(await screen.findByRole("button", { name: `Advanced amount for ${id}` }));
  const amount = await screen.findByRole("textbox", { name: `Amount of ${id}` });
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  const problem = `soup/${id}: state param $texture is not a quantity`;

  await user.clear(amount);
  await user.type(amount, "$texture");
  await user.tab();
  expect(save.disabled).toBe(true);
  expect(screen.getByText(problem)).toBeDefined();
  const simple = screen.getByRole<HTMLButtonElement>("button", { name: `Simple amount for ${id}` });
  expect(simple.disabled).toBe(true);
  await user.click(save);
  expect(requests).not.toContain("POST /api/v1/recipes/soup/versions");

  await user.clear(amount);
  await user.type(amount, "$amount");
  await user.tab();
  await user.click(simple);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: `Amount basis for ${id}` }).value).toBe("$amount");
  expect(screen.queryByText(problem)).toBeNull();
  expect(save.disabled).toBe(false);
});

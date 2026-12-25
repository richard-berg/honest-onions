// @vitest-environment jsdom
import { buildLibrary, compareCodeUnits, expand } from "@honestonions/engines/core";
import { shoppingList } from "@honestonions/engines/scale";
import { Bundle, FORMAT } from "@honestonions/recipe-schema";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const params = {
  flour: { kind: "quantity", default: "100 g" },
  salt: { kind: "quantity", default: "10 g" },
};
const lib = buildLibrary([
  Bundle.parse({
    format: FORMAT,
    products: ["flour", "salt", "dough"].map((id) => ({ id, name: id })),
    implementations: [
      {
        id: "dough",
        produces: [{ port: "out", product: "dough" }],
        params,
        nodes: [
          { id: "flour", kind: "input", product: "flour", qty: "$flour" },
          { id: "salt", kind: "input", product: "salt", qty: "$salt" },
          { id: "mix", kind: "op", technique: "mix", text: "Mix.", in: ["flour", "salt"] },
        ],
        outputs: { out: { from: "mix" } },
      },
    ],
  }),
]);

/** Like the view API, show defaults in untouched fields and expanded amounts in the shopping list. */
function renderDough(initial: string[] = []) {
  const query = new URLSearchParams({ choose: "oil=olive" });
  for (const entry of initial) query.append("param", entry);
  const groceries: unknown[] = [];
  const cooks: unknown[] = [];
  let last = new URLSearchParams();
  const { user } = renderAt(`/recipes/dough?${query.toString()}`, {
    "GET /api/v1/recipes/dough/view": (request) => {
      last = new URL(request.url).searchParams;
      const asked = Object.fromEntries(
        last.getAll("param").map((entry) => {
          const at = entry.indexOf("=");
          return [entry.slice(0, at), entry.slice(at + 1)];
        }),
      );
      const expansion = expand(lib, "dough", { params: asked });
      return json({
        ref: "dough",
        target: "sha-256:dough",
        title: "Dough",
        maturity: "L2",
        params: Object.entries(params).map(([name, spec]) => ({ name, ...spec, value: asked[name] ?? spec.default })),
        choices: [{ path: "oil", options: ["olive", "canola"], option: "olive", by: "cook" }],
        card: "Dough",
        expanded: "Mix.",
        graph: null,
        shopping: shoppingList(expansion, lib).lines.map((line) => ({ ...line, name: line.product })),
        issues: expansion.issues,
      });
    },
    "POST /api/v1/grocery/from-recipe": async (request) => {
      groceries.push(await request.json());
      return json({ ids: ["flour", "salt"] }, 201);
    },
    "POST /api/v1/cooks": async (request) => {
      cooks.push(await request.json());
      return json({ id: "c1" }, 201);
    },
  });

  const update = async (name: string, value: string) => {
    const field = await screen.findByRole("textbox", { name });
    await user.clear(field);
    await user.type(field, value);
    await user.click(screen.getByRole("button", { name: "Update" }));
    await screen.findByText(`${name}: ${value}`);
  };
  const expectView = (overrides: Record<string, string>, salt: string) => {
    const expected = Object.entries(overrides).map(([name, value]) => `${name}=${value}`);
    expect(last.getAll("param").toSorted(compareCodeUnits)).toEqual(expected.toSorted(compareCodeUnits));
    expect(last.getAll("choose")).toEqual(["oil=olive"]);
    expect(screen.getByText("flour: 200 g")).toBeDefined();
    expect(screen.getByText(`salt: ${salt}`)).toBeDefined();
  };
  return { user, update, expectView, groceries, cooks };
}

test.each([
  { rule: "scales untouched salt", salt: undefined },
  { rule: "keeps the flour override when the cook sets salt too", salt: "30 g" },
])("$rule in the recipe, grocery list and Cook", async ({ salt }) => {
  const { user, update, expectView, groceries, cooks } = renderDough();
  const overrides: Record<string, string> = { flour: "200 g" };
  await update("flour", "200 g");
  expectView(overrides, "20 g");

  if (salt !== undefined) {
    await update("salt", salt);
    overrides.salt = salt;
    expectView(overrides, salt);
  }

  const recipe = { ref: "dough", params: overrides, choose: { oil: "olive" } };
  await user.click(screen.getByRole("button", { name: "Add to grocery list" }));
  await screen.findByText("Added to your grocery list.");
  expect(groceries).toEqual([recipe]);

  const value = "2026-12-25T18:00";
  fireEvent.change(screen.getByLabelText("Serve at"), { target: { value } });
  await user.click(screen.getByRole("button", { name: "Start cooking" }));
  await waitFor(() => {
    expect(cooks).toEqual([{ ...recipe, serveBy: new Date(value).toISOString() }]);
  });
});

test("retains an explicit salt amount even when it equals the recipe default", async () => {
  const { update, expectView } = renderDough(["salt=10 g"]);
  await update("flour", "200 g");
  expectView({ salt: "10 g", flour: "200 g" }, "10 g");
});

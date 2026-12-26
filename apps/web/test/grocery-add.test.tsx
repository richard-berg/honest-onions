// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

test("keeps the next grocery item typed while the first addition saves", async () => {
  const first = Promise.withResolvers<Response>();
  const posted: unknown[] = [];
  const eggs = { id: "e", text: "eggs", product: null, checked: false, totals: [], unquantified: [], recipes: [] };
  const milk = { ...eggs, id: "m", text: "milk" };
  const { user } = renderAt("/grocery", {
    "GET /api/v1/grocery": () => json({ items: [eggs, milk].slice(0, posted.length) }),
    "POST /api/v1/grocery": async (request) => {
      posted.push(await request.json());
      return posted.length === 1 ? first.promise : json({ id: milk.id }, 201);
    },
  });

  const input = await screen.findByLabelText<HTMLInputElement>("Add an item");
  await user.type(input, "eggs{Enter}");
  await waitFor(() => {
    expect(posted).toEqual([{ text: "eggs" }]);
  });
  await user.clear(input);
  await user.type(input, " milk ");
  expect(input.value).toBe(" milk ");

  first.resolve(json({ id: eggs.id }, 201));
  expect(await screen.findAllByRole("checkbox", { name: "eggs" })).toHaveLength(1);
  expect(input.value).toBe(" milk ");

  await user.click(screen.getByRole("button", { name: "Add" }));
  await screen.findByRole("checkbox", { name: "milk" });
  expect(posted).toEqual([{ text: "eggs" }, { text: "milk" }]);
  expect(input.value).toBe("");
});

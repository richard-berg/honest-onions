// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

test.each([" milk ", "eggs"])("preserves '%s' entered while saving eggs", async (next) => {
  const posted: unknown[] = [];
  const eggs = { id: "1", text: "eggs", product: null, checked: false, totals: [], unquantified: [], recipes: [] };
  const first = Promise.withResolvers<typeof eggs>();
  const second = { ...eggs, id: "2", text: next.trim() };
  const items: (typeof eggs)[] = [];
  const { user } = renderAt("/grocery", {
    "GET /api/v1/grocery": () => json({ items }),
    "POST /api/v1/grocery": async (request) => {
      posted.push(await request.json());
      const item = posted.length === 1 ? await first.promise : second;
      items.push(item);
      return json({ id: item.id }, 201);
    },
  });

  const input = await screen.findByLabelText<HTMLInputElement>("Add an item");
  await user.type(input, "eggs{Enter}");
  await waitFor(() => {
    expect(posted).toEqual([{ text: "eggs" }]);
  });
  await user.clear(input);
  await user.type(input, next);
  expect(input.value).toBe(next);

  first.resolve(eggs);
  expect(await screen.findAllByRole("checkbox", { name: "eggs" })).toHaveLength(1);
  expect(input.value).toBe(next);

  await user.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => {
    const list = within(screen.getByRole("region", { name: "Items" }));
    expect(list.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["eggs", second.text]);
  });
  expect(posted).toEqual([{ text: "eggs" }, { text: second.text }]);
  expect(input.value).toBe("");
});

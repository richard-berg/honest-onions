// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const added = "Added to your grocery list.";
const failed = "Couldn't add to your grocery list. Try again.";
const success = () => json({ ids: ["flour"] }, 201);
const failure = () => json({ status: 500 }, 500);
const initial = { ref: "apple-pie", params: { pies: "2 {pie}" }, choose: { syrup: "maple" } };
const scaled = { ...initial, params: { pies: "3 {pie}" } };
const picked = { ...initial, choose: { syrup: "sorghum" } };
const query = new URLSearchParams({ param: "pies=2 {pie}", choose: "syrup=maple" });
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add to grocery list" });

/** Show which shopping list has loaded before checking its grocery feedback. */
function pie(ref: string) {
  return (request: Request) => {
    const search = new URL(request.url).searchParams;
    const pies = search.get("param")?.slice("pies=".length) ?? "1 {pie}";
    const syrup = search.get("choose")?.slice("syrup=".length) ?? "maple";
    return json({
      ref,
      target: "sha-256:pie",
      title: ref,
      maturity: "L3",
      params: [{ name: "pies", kind: "scale", default: "1 {pie}", value: pies }],
      choices: [{ path: "syrup", options: ["maple", "sorghum"], option: syrup, by: "cook" }],
      card: "Pie",
      expanded: `${ref} · ${pies} · ${syrup}`,
      graph: null,
      shopping: [],
      issues: [],
    });
  };
}

function renderPie(first: Response | Promise<Response>) {
  const posted: unknown[] = [];
  const { user, router } = renderAt(`/recipes/apple-pie?${query.toString()}`, {
    "GET /api/v1/recipes/apple-pie/view": pie("apple-pie"),
    "GET /api/v1/recipes/pear-pie/view": pie("pear-pie"),
    "POST /api/v1/grocery/from-recipe": async (request) => {
      posted.push(await request.json());
      return posted.length === 1 ? first : success();
    },
  });

  const add = async () => user.click(await screen.findByRole("button", { name: "Add to grocery list" }));
  const change = async (next: typeof initial) => {
    if (next.ref !== initial.ref) {
      await act(() => router.navigate(`/recipes/${next.ref}?${query.toString()}`));
    } else if (next.params.pies !== initial.params.pies) {
      const field = screen.getByRole("textbox", { name: "pies" });
      await user.clear(field);
      await user.type(field, "3 {{pie}");
      await user.click(screen.getByRole("button", { name: "Update" }));
    } else {
      await user.selectOptions(screen.getByRole("combobox", { name: "syrup" }), next.choose.syrup);
    }
    await screen.findByText(`${next.ref} · ${next.params.pies} · ${next.choose.syrup}`);
  };
  const addAgain = async (next: typeof initial) => {
    expect(screen.queryByText(added)).toBeNull();
    expect(screen.queryByText(failed)).toBeNull();
    await add();
    await screen.findByText(added);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(posted).toEqual([initial, next]);
  };
  return { add, change, addAgain, posted };
}

test.each([
  { change: "scale", next: scaled, response: success, message: added },
  { change: "choice", next: picked, response: failure, message: failed },
])("changing the $change clears the previous grocery result", async ({ next, response, message }) => {
  const page = renderPie(response());
  await page.add();
  await screen.findByText(message);
  await page.change(next);
  await page.addAgain(next);
});

test.each([
  { change: "scale", next: scaled, result: "failure" },
  { change: "choice", next: picked, result: "success" },
  { change: "recipe", next: { ...initial, ref: "pear-pie" }, result: "network error" },
])("changing the $change during an add hides its late $result", async ({ next, result }) => {
  const first = Promise.withResolvers<Response>();
  const page = renderPie(first.promise);
  await page.add();
  await waitFor(() => {
    expect(page.posted).toEqual([initial]);
  });
  expect(button().disabled).toBe(true);
  await page.change(next);
  expect(button().disabled).toBe(true);
  if (result === "network error") first.reject(new TypeError("offline"));
  else first.resolve(result === "success" ? success() : failure());
  await waitFor(() => {
    expect(button().disabled).toBe(false);
  });
  await page.addAgain(next);
});

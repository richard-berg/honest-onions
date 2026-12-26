// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Schemas } from "../src/api/client.ts";
import { json, renderAt } from "./render.tsx";

const ref = "pies/apple";
const path = "/recipes/pies%2Fapple";
const id = "0b9c7a52-6d3e-4f7b-9a1e-2c8d5f4e1a90";
const progress = `GET /api/v1/conversions/${id}`;
const draft = `GET /api/v1${path}/draft`;
const view: Schemas["RecipeView"] = {
  ref,
  target: "sha-256:pie",
  title: "Apple Pie",
  maturity: "L0",
  params: [],
  choices: [],
  card: "Apple Pie",
  expanded: null,
  shopping: [],
  issues: [],
  graph: null,
};

type Status = Schemas["Conversion"]["status"];

function conversion(recipe: string, status: Status): Schemas["Conversion"] {
  return {
    id,
    ref: recipe,
    model: "test:model",
    status,
    draft: status === "done" ? "sha-256:draft" : null,
    error: status === "failed" ? "The reply failed the checks." : null,
    warnings: [],
    failures: [],
  };
}

function openRecipe(read: () => Schemas["Conversion"], hasDraft = false) {
  const { requests } = renderAt(`${path}?conversion=${id}`, {
    [`GET /api/v1${path}/view`]: () => json(view),
    [progress]: () => json(read()),
    [draft]: () => (hasDraft ? json({ ref }) : json({ status: 404 }, 404)),
  });
  return () => requests.filter((request) => request.includes("/conversions") || request.endsWith("/draft"));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const statuses: Status[] = ["queued", "running", "failed", "done"];
test.each(statuses)("ignores another recipe's %s conversion and checks this recipe for a draft", async (status) => {
  const requests = openRecipe(() => conversion("pies/pear", status));
  await screen.findByRole("heading", { name: view.title });
  await act(() => vi.advanceTimersByTimeAsync(5000));

  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("link", { name: "Review the draft" })).toBeNull();
  expect(screen.getByRole("button", { name: "Convert this recipe" })).toBeDefined();
  expect(requests()).toEqual([progress, draft]);
});

test("a mismatch on a later poll stops progress and reveals this recipe's existing draft", async () => {
  let result = conversion(ref, "running");
  const requests = openRecipe(() => result, true);
  await screen.findByText("Converting…");
  result = conversion("pies/pear", "running");
  await act(() => vi.advanceTimersByTimeAsync(5000));

  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("link", { name: "Review the draft" }).getAttribute("href")).toBe(`${path}/review`);
  expect(screen.queryByRole("button", { name: "Convert this recipe" })).toBeNull();
  expect(requests()).toEqual([progress, progress, draft]);
});

test("follows a matching conversion to its draft without a separate draft check", async () => {
  let result = conversion(ref, "running");
  const requests = openRecipe(() => result);
  await screen.findByText("Converting…");
  result = conversion(ref, "done");
  await act(() => vi.advanceTimersByTimeAsync(5000));

  expect(screen.getByRole("link", { name: "Review the draft" }).getAttribute("href")).toBe(`${path}/review`);
  expect(requests()).toEqual([progress, progress]);
});

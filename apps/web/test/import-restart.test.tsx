// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { Schemas } from "../src/api/client.ts";
import { json, renderAt } from "./render.tsx";

const fileResult: Schemas["Import"] = {
  id: "file",
  status: "done",
  total: 3,
  imported: 1,
  duplicates: 1,
  failures: [{ index: 2, name: "Soup", reason: "no ingredients" }],
  error: null,
  recipes: [{ ref: "toast", title: "Toast" }],
};

/** Start a file import and hold the next web import's first poll until the test answers it. */
async function startFile(first: Response | Promise<Response>) {
  const second = Promise.withResolvers<Response>();
  const { user, requests } = renderAt("/import", {
    "POST /api/v1/imports": () => json({ id: "file" }, 202),
    "GET /api/v1/imports/file": () => first,
    "POST /api/v1/imports/url": () => json({ id: "web" }, 202),
    "GET /api/v1/imports/web": () => second.promise,
  });
  await user.upload(await screen.findByLabelText("Paprika export"), new File(["zip"], "a.paprikarecipes"));
  await user.click(screen.getByRole("button", { name: "Import file" }));
  await waitFor(() => {
    expect(requests).toContain("GET /api/v1/imports/file");
  });

  const startWeb = async () => {
    await user.type(screen.getByRole("textbox", { name: "Recipe page address" }), "https://example.com/jam");
    await user.click(screen.getByRole("button", { name: "Import from web" }));
    await waitFor(() => {
      expect(requests).toContain("GET /api/v1/imports/web");
    });
  };
  const finishWeb = async () => {
    const result: Schemas["Import"] = {
      id: "web",
      status: "done",
      total: 1,
      imported: 1,
      duplicates: 0,
      failures: [],
      error: null,
      recipes: [{ ref: "jam", title: "Jam" }],
    };
    second.resolve(json(result));
    expect(await screen.findByRole("link", { name: "Jam" })).toBeDefined();
    expect(screen.queryByRole("status")).toBeNull();
  };
  return { startWeb, finishWeb };
}

function expectLoading() {
  const main = within(screen.getByRole("main"));
  expect(main.getByRole("status").textContent).toBe("Importing…");
  expect(main.queryByRole("alert")).toBeNull();
  expect(main.queryByRole("link")).toBeNull();
  expect(main.queryByText(/Imported 1 recipe|already in your library/)).toBeNull();
  expect(main.queryByText("Soup: no ingredients")).toBeNull();
}

describe("starting another import on the same page", () => {
  test("clears the previous counts, recipe links and failures before the new poll answers", async () => {
    const { startWeb, finishWeb } = await startFile(json(fileResult));
    await screen.findByRole("link", { name: "Toast" });
    expect(screen.getByRole("main").textContent).toContain("Imported 1 recipe. 1 already in your library.");
    expect(screen.getByText("Soup: no ingredients")).toBeDefined();

    await startWeb();
    expectLoading();
    await finishWeb();
  });

  test("clears the previous import's error before the new poll answers", async () => {
    const failed: Schemas["Import"] = {
      id: "file",
      status: "failed",
      total: null,
      imported: 0,
      duplicates: 0,
      failures: [],
      error: "Invalid archive.",
      recipes: [],
    };
    const { startWeb, finishWeb } = await startFile(json(failed));
    expect((await screen.findByRole("alert")).textContent).toBe("Invalid archive.");

    await startWeb();
    expectLoading();
    await finishWeb();
  });

  test("a late answer from the file import cannot replace the newer result", async () => {
    const first = Promise.withResolvers<Response>();
    const { startWeb, finishWeb } = await startFile(first.promise);
    await startWeb();
    expectLoading();
    await finishWeb();

    await act(async () => {
      first.resolve(json(fileResult));
      await first.promise;
    });
    expect(screen.getByRole("link", { name: "Jam" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Toast" })).toBeNull();
  });
});

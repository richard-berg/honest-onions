// Target: apps/web/test/import-poll.test.tsx
// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const done = {
  id: "i1",
  status: "done",
  total: 1,
  imported: 1,
  duplicates: 0,
  failures: [],
  error: null,
  recipes: [],
};

describe("the import screen after a failed request", () => {
  test.each([
    ["the server fails", () => json({ status: 500 }, 500)],
    [
      "the network drops",
      (): Response => {
        throw new TypeError("offline");
      },
    ],
  ])(
    "keeps asking when %s",
    async (_name, failure) => {
      let polls = 0;
      const { user } = renderAt("/import", {
        "POST /api/v1/imports/url": () => json({ id: "i1" }, 202),
        "GET /api/v1/imports/i1": () => (polls++ === 0 ? failure() : json(done)),
      });
      await user.type(await screen.findByRole("textbox", { name: "Recipe page address" }), "https://example.com/soup");
      await user.click(screen.getByRole("button", { name: "Import from web" }));
      expect((await screen.findByRole("alert")).textContent).toBe("Couldn't check the import. Try again.");
      await waitFor(() => {
        expect(screen.getByRole("main").textContent).toContain("Imported 1 recipe.");
      });
    },
    15_000,
  );
});

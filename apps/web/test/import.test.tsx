// Target: apps/web/test/import.test.tsx
// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const status = (over: object) => ({
  id: "i1",
  status: "done",
  total: null,
  imported: 0,
  duplicates: 0,
  failures: [],
  error: null,
  recipes: [],
  ...over,
});
const slow = { timeout: 5000 };
const main = () => screen.getByRole("main").textContent;
const enter = async (user: ReturnType<typeof renderAt>["user"]) => {
  await user.type(await screen.findByRole("textbox", { name: "Recipe page address" }), "https://example.com/soup");
  await user.click(screen.getByRole("button", { name: "Import from web" }));
};

describe("the import screen", () => {
  test("imports a web page and links to the library", async () => {
    const bodies: unknown[] = [];
    const { user } = renderAt("/import", {
      "POST /api/v1/imports/url": async (request) => {
        bodies.push(await request.json());
        return json({ id: "i1" }, 202);
      },
      "GET /api/v1/imports/i1": () => json(status({ imported: 1 })),
    });
    await enter(user);
    await waitFor(() => {
      expect(main()).toContain("Imported 1 recipe.");
    }, slow);
    expect(bodies).toEqual([{ url: "https://example.com/soup" }]);
    expect(screen.getByRole("link", { name: "See your library" }).getAttribute("href")).toBe("/library");
  }, 15_000);

  test("uploads a Paprika export as the form's file field", async () => {
    const posted: { type: string; body: string }[] = [];
    const { user } = renderAt("/import", {
      "POST /api/v1/imports": async (request) => {
        posted.push({ type: request.headers.get("content-type") ?? "", body: await request.text() });
        return json({ id: "i1" }, 202);
      },
      "GET /api/v1/imports/i1": () => json(status({ total: 2, imported: 2 })),
    });
    await user.upload(await screen.findByLabelText("Paprika export"), new File(["zip"], "a.paprikarecipes"));
    await user.click(screen.getByRole("button", { name: "Import file" }));
    await waitFor(() => {
      expect(main()).toContain("Imported 2 recipes.");
    }, slow);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.type).toContain("multipart/form-data; boundary=");
    expect(posted[0]?.body).toContain('name="file"');
  }, 15_000);

  test("follows the import while it runs, then lists what failed", async () => {
    const answers = [
      status({ status: "queued" }),
      status({ status: "running", total: 4, imported: 1 }),
      status({
        total: 4,
        imported: 2,
        duplicates: 1,
        failures: [
          { index: 2, name: "Soup", reason: "no ingredients" },
          { index: 3, reason: "not a recipe" },
        ],
      }),
    ];
    let polls = 0;
    const { user } = renderAt("/import", {
      "POST /api/v1/imports/url": () => json({ id: "i1" }, 202),
      "GET /api/v1/imports/i1": () => json(answers[Math.min(polls++, answers.length - 1)]),
    });
    await enter(user);
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("Importing… 1 of 4 recipes imported.");
    }, slow);
    await waitFor(() => {
      expect(main()).toContain("Imported 2 recipes. 1 already in your library.");
    }, slow);
    expect(screen.getByRole("heading", { level: 2, name: "Couldn't import" })).toBeDefined();
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toContain("Soup: no ingredients");
    expect(items).toContain("Recipe 4: not a recipe");
    // A finished import isn't asked about again.
    const asked = polls;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(polls).toBe(asked);
  }, 20_000);

  test("shows why a whole import failed", async () => {
    const { user } = renderAt("/import", {
      "POST /api/v1/imports/url": () => json({ id: "i1" }, 202),
      "GET /api/v1/imports/i1": () => json(status({ status: "failed", error: "That page holds no recipe." })),
    });
    await enter(user);
    expect((await screen.findByRole("alert", {}, slow)).textContent).toBe("That page holds no recipe.");
  }, 15_000);

  const refused: [string, number, string, FakeApi?][] = [
    ["an address the API refuses", 422, "Enter a web address that starts with http or https."],
    ["a signed-out visitor", 401, "Sign in to import recipes."],
    ["a visitor with no household", 404, "You're not in a household yet."],
    ["a server error", 500, "Couldn't start the import. Try again."],
  ];
  test.each(refused)("explains %s", async (_name, code, message) => {
    const { user } = renderAt("/import", { "POST /api/v1/imports/url": () => json({ status: code }, code) });
    await enter(user);
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  test("says when a file is too large", async () => {
    const { user } = renderAt("/import", { "POST /api/v1/imports": () => json({ status: 413 }, 413) });
    await user.upload(await screen.findByLabelText("Paprika export"), new File(["zip"], "a.paprikarecipes"));
    await user.click(screen.getByRole("button", { name: "Import file" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That file is too large.");
  });
});

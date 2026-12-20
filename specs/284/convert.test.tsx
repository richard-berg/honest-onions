// Target: apps/web/test/convert.test.tsx
// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const ID = "0b9c7a52-6d3e-4f7b-9a1e-2c8d5f4e1a90";
const START = "POST /api/v1/conversions";
const PROGRESS = `GET /api/v1/conversions/${ID}`;
const DRAFT = "GET /api/v1/recipes/apple-pie/draft";
const VIEW = "GET /api/v1/recipes/apple-pie/view";

const view = (maturity: string) => ({
  ref: "apple-pie",
  target: "sha-256:pie",
  title: "Apple Pie",
  maturity,
  params: [],
  choices: [],
  card: "## Apple Pie",
  expanded: null,
  shopping: [],
  issues: [],
});

const conversion = (status: string, error: string | null = null) => ({
  id: ID,
  ref: "apple-pie",
  model: "test:model",
  status,
  draft: status === "done" ? "sha-256:draft" : null,
  error,
  warnings: [],
  failures: [],
});

/** A fake API whose conversion reads answer each of `reads` in turn, then the last one again. */
function fake(
  options: { reads?: (() => Response)[]; start?: () => Response; extra?: FakeApi; maturity?: string } = {},
) {
  const queued: unknown[] = [];
  const reads = options.reads ?? [() => json(conversion("queued"))];
  let at = 0;
  const routes: FakeApi = {
    [VIEW]: () => json(view(options.maturity ?? "L0")),
    [START]: async (request) => {
      queued.push(await request.json());
      return options.start?.() ?? json({ id: ID }, 202);
    },
    [PROGRESS]: () => {
      const read = reads[Math.min(at, reads.length - 1)];
      at += 1;
      return read === undefined ? json({ title: "No", status: 500 }, 500) : read();
    },
    ...options.extra,
  };
  return { routes, queued };
}

const is =
  (status: string, error: string | null = null) =>
  () =>
    json(conversion(status, error));
const button = () => screen.findByRole("button", { name: "Convert this recipe" });
const noButton = () => screen.queryByRole("button", { name: "Convert this recipe" });
const count = (requests: readonly string[], key: string) => requests.filter((each) => each === key).length;
const pause = () => new Promise((resolve) => setTimeout(resolve, 2500));

describe("converting an imported recipe", () => {
  test("the button queues a conversion of this recipe and keeps its id in the address", async () => {
    const api = fake();
    const { user, router, requests } = renderAt("/recipes/apple-pie", api.routes);
    await user.click(await button());
    await screen.findByText("Conversion queued.");
    expect(api.queued).toEqual([{ ref: "apple-pie" }]);
    expect(router.state.location.search).toBe(`?conversion=${ID}`);
    expect(noButton()).toBeNull();
    expect(count(requests, VIEW)).toBe(1);
  });

  test("follows the conversion from queued through running to a link to the review screen", async () => {
    const api = fake({ reads: [is("queued"), is("running"), is("done")] });
    const { user, requests } = renderAt("/recipes/apple-pie", api.routes);
    await user.click(await button());
    await screen.findByText("Conversion queued.");
    await screen.findByText("Converting…");
    const link = await screen.findByRole("link", { name: "Review the draft" });
    expect(link.getAttribute("href")).toBe("/recipes/apple-pie/review");
    screen.getByText("The draft is ready.");
    await pause();
    expect(count(requests, PROGRESS)).toBe(3);
  });

  test("a failed conversion says why and can be tried again", async () => {
    const api = fake({ reads: [is("failed", "the model's reply failed the checks")] });
    const { user, requests } = renderAt("/recipes/apple-pie", api.routes);
    await user.click(await button());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't convert this recipe: the model's reply failed the checks",
    );
    await pause();
    expect(count(requests, PROGRESS)).toBe(1);
    await user.click(await button());
    expect(api.queued).toHaveLength(2);
  });

  test("a failed conversion with no reason says only that it failed", async () => {
    const api = fake({ reads: [is("failed")] });
    renderAt(`/recipes/apple-pie?conversion=${ID}`, api.routes);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't convert this recipe.");
  });

  test("opening the address again follows the same conversion without queueing another", async () => {
    const api = fake({ reads: [is("running")] });
    const { requests } = renderAt(`/recipes/apple-pie?conversion=${ID}`, api.routes);
    await screen.findByText("Converting…");
    expect(noButton()).toBeNull();
    expect(count(requests, START)).toBe(0);
  });

  test("a read that fails is asked again", async () => {
    const api = fake({ reads: [() => json({ title: "No", status: 500 }, 500), is("done")] });
    renderAt(`/recipes/apple-pie?conversion=${ID}`, api.routes);
    await screen.findByRole("link", { name: "Review the draft" });
  });

  test("an id the server doesn't know offers the button again", async () => {
    const api = fake({ reads: [() => json({ title: "Not found", status: 404 }, 404)] });
    const { requests } = renderAt(`/recipes/apple-pie?conversion=${ID}`, api.routes);
    await button();
    await pause();
    expect(count(requests, PROGRESS)).toBe(1);
  });

  test("a draft already waiting is linked instead of the button", async () => {
    const api = fake({ extra: { [DRAFT]: () => json({ ref: "apple-pie" }) } });
    renderAt("/recipes/apple-pie", api.routes);
    const link = await screen.findByRole("link", { name: "Review the draft" });
    expect(link.getAttribute("href")).toBe("/recipes/apple-pie/review");
    expect(noButton()).toBeNull();
  });

  test("says when no conversion model is configured", async () => {
    const api = fake({
      start: () => json({ title: "Conflict", status: 409, detail: "no conversion model is configured" }, 409),
    });
    const { user, router } = renderAt("/recipes/apple-pie", api.routes);
    await user.click(await button());
    expect((await screen.findByRole("alert")).textContent).toBe("Conversion isn't set up on this server.");
    expect(router.state.location.search).toBe("");
  });

  test.each([409, 500])("any other refusal (%i) asks to try again", async (status) => {
    const api = fake({ start: () => json({ title: "No", status }, status) });
    const { user } = renderAt("/recipes/apple-pie", api.routes);
    await user.click(await button());
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't convert this recipe. Try again.");
    await button();
  });

  test("a converted recipe has no button and asks for no draft", async () => {
    const api = fake({ maturity: "L2" });
    const { requests } = renderAt("/recipes/apple-pie", api.routes);
    await screen.findByRole("heading", { level: 2, name: "Groceries" });
    expect(noButton()).toBeNull();
    expect(count(requests, DRAFT)).toBe(0);
  });
});

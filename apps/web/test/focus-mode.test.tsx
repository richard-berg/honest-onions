// Target: apps/web/test/focus-mode.test.tsx
// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const task = (node: string, load: number) => ({
  node,
  start: -600,
  end: 0,
  load,
  resources: load > 0 ? ["cook"] : ["oven"],
  range: { min: 600 },
});
const step = (node: string, text: string, recipe: string | null = null) => ({
  node,
  text,
  ingredients: [] as { name: string; amount: string | null }[],
  recipe,
});
const event = (type: string, node: string | null) => ({
  id: `${type}-${node ?? ""}`,
  type,
  node,
  text: null,
  at: "2026-12-20T17:00:00.000Z",
});

const mix = {
  ...step("mix", "Whisk the batter.", "Sponge"),
  ingredients: [
    { name: "flour", amount: "250 g" },
    { name: "salt", amount: null },
  ],
};

const cook = (events: ReturnType<typeof event>[] = []) => ({
  id: "c1",
  ref: "sponge-cake",
  version: "sha-256:cake",
  title: "Sponge Cake",
  params: {},
  choose: {},
  serveBy: "2026-12-20T18:00:00.000Z",
  mode: "jit",
  kitchen: "typical-us-apartment",
  timeline: {
    mode: "jit",
    tasks: [task("mix", 100), task("bake", 0), task("frost", 100)],
    goals: { F: 0, S: 0, O: 0 },
    issues: [],
  },
  steps: [mix, step("bake", "Bake for 30 minutes."), step("frost", "Frost the cake.")],
  events,
});

/** A Cook API that records each posted event. */
function cookApi(body: unknown = cook(), answer: () => Response | Promise<Response> = () => json({ id: "e1" }, 201)) {
  const posted: unknown[] = [];
  const fake: FakeApi = {
    "GET /api/v1/cooks/c1": () => json(body),
    "POST /api/v1/cooks/c1/events": async (request) => {
      posted.push(await request.json());
      return answer();
    },
  };
  return { fake, posted };
}

const region = (name: string) => screen.findByRole("region", { name });
const queryRegion = (name: string) => screen.queryByRole("region", { name });
const next = () => screen.getByRole("button", { name: "Next" });
const items = (element: HTMLElement) =>
  within(element)
    .getAllByRole("listitem")
    .map((li) => li.textContent);

afterEach(() => {
  Reflect.deleteProperty(navigator, "wakeLock");
  Reflect.deleteProperty(document, "visibilityState");
});

describe("focus mode", () => {
  test("shows the first step with its ingredients and recipe, and what's coming", async () => {
    renderAt("/cooks/c1", cookApi().fake);
    const now = await region("Now");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sponge Cake");
    expect(now.textContent).toContain("Whisk the batter.");
    expect(now.textContent).toContain("Sponge");
    expect(items(now)).toEqual(["flour: 250 g", "salt"]);
    expect(items(await region("Coming up"))).toEqual(["Bake for 30 minutes.", "Frost the cake."]);
    expect(queryRegion("Running")).toBeNull();
  });

  test("Next records a hands-on step as done and moves on", async () => {
    const api = cookApi();
    const { user } = renderAt("/cooks/c1", api.fake);
    await region("Now");
    await user.click(next());
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain("Bake for 30 minutes.");
    });
    expect(api.posted).toEqual([{ type: "step-done", node: "mix" }]);
    expect(queryRegion("Running")).toBeNull();
  });

  test("Next on a passive step starts it and lists it as running until it's marked done", async () => {
    const api = cookApi(cook([event("step-done", "mix")]));
    const { user } = renderAt("/cooks/c1", api.fake);
    expect((await region("Now")).textContent).toContain("Bake for 30 minutes.");
    await user.click(next());
    const running = await region("Running");
    expect(running.textContent).toContain("Bake for 30 minutes.");
    expect(screen.getByRole("region", { name: "Now" }).textContent).toContain("Frost the cake.");
    await user.click(within(running).getByRole("button", { name: "Done" }));
    await waitFor(() => {
      expect(queryRegion("Running")).toBeNull();
    });
    expect(api.posted).toEqual([
      { type: "step-start", node: "bake" },
      { type: "step-done", node: "bake" },
    ]);
  });

  test("picks up where the recorded events left off", async () => {
    const events = [event("step-done", "mix"), event("step-start", "bake"), event("note", null)];
    renderAt("/cooks/c1", cookApi(cook(events)).fake);
    expect((await region("Now")).textContent).toContain("Frost the cake.");
    expect((await region("Running")).textContent).toContain("Bake for 30 minutes.");
    expect(queryRegion("Coming up")).toBeNull();
  });

  test("waits on a running step when nothing else is left", async () => {
    const events = [event("step-done", "mix"), event("step-start", "bake"), event("step-done", "frost")];
    renderAt("/cooks/c1", cookApi(cook(events)).fake);
    expect((await region("Now")).textContent).toContain("Waiting on what's running.");
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  test("says when every step is done", async () => {
    const events = ["mix", "bake", "frost"].map((node) => event("step-done", node));
    renderAt("/cooks/c1", cookApi(cook(events)).fake);
    expect((await region("Now")).textContent).toContain("All done.");
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(queryRegion("Running")).toBeNull();
    expect(queryRegion("Coming up")).toBeNull();
  });

  test("an L0 recipe's steps, which have no tasks, are recorded as done", async () => {
    const body = { ...cook(), timeline: { ...cook().timeline, tasks: [] } };
    const api = cookApi(body);
    const { user } = renderAt("/cooks/c1", api.fake);
    await region("Now");
    await user.click(next());
    await waitFor(() => {
      expect(api.posted).toEqual([{ type: "step-done", node: "mix" }]);
    });
  });

  test("a step that doesn't save stays current and says so", async () => {
    const api = cookApi(cook(), () => json({ status: 500 }, 500));
    const { user } = renderAt("/cooks/c1", api.fake);
    await region("Now");
    await user.click(next());
    expect((await screen.findByRole("alert")).textContent).toBe("That didn't save. Try again.");
    expect(screen.getByRole("region", { name: "Now" }).textContent).toContain("Whisk the batter.");
  });

  test("a second tap while saving records nothing more", async () => {
    let release: (response: Response) => void = () => undefined;
    const api = cookApi(
      cook(),
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = renderAt("/cooks/c1", api.fake);
    await region("Now");
    await user.click(next());
    await user.click(next());
    await waitFor(() => {
      expect(api.posted).toHaveLength(1);
    });
    release(json({ id: "e1" }, 201));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain("Bake for 30 minutes.");
    });
    expect(api.posted).toHaveLength(1);
  });

  test("a Cook that isn't there is explained", async () => {
    renderAt("/cooks/nope");
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't find that cook.");
  });
});

/** A stand-in for the Wake Lock API, which jsdom lacks. */
function fakeWakeLock() {
  const releases: ReturnType<typeof vi.fn>[] = [];
  const request = vi.fn((_type: string) => {
    const release = vi.fn(() => Promise.resolve());
    releases.push(release);
    return Promise.resolve({ release });
  });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  return { request, releases };
}

describe("the screen stays awake", () => {
  test("asks for a screen wake lock and releases it on leaving", async () => {
    const lock = fakeWakeLock();
    const view = renderAt("/cooks/c1", cookApi().fake);
    await region("Now");
    await waitFor(() => {
      expect(lock.request).toHaveBeenCalledWith("screen");
    });
    view.unmount();
    await waitFor(() => {
      for (const release of lock.releases) expect(release).toHaveBeenCalled();
    });
    expect(lock.releases.length).toBeGreaterThan(0);
  });

  test("asks again when the page comes back into view", async () => {
    let visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    const lock = fakeWakeLock();
    renderAt("/cooks/c1", cookApi().fake);
    await region("Now");
    await waitFor(() => {
      expect(lock.request).toHaveBeenCalled();
    });
    const before = lock.request.mock.calls.length;
    visibility = "hidden";
    fireEvent(document, new Event("visibilitychange"));
    expect(lock.request.mock.calls.length).toBe(before);
    visibility = "visible";
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => {
      expect(lock.request.mock.calls.length).toBe(before + 1);
    });
  });

  test("a refused wake lock doesn't break the screen", async () => {
    const request = vi.fn(() => Promise.reject(new Error("NotAllowedError")));
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
    renderAt("/cooks/c1", cookApi().fake);
    expect((await region("Now")).textContent).toContain("Whisk the batter.");
    await waitFor(() => {
      expect(request).toHaveBeenCalled();
    });
  });
});

const view = {
  ref: "apple-pie",
  target: "sha-256:pie",
  title: "Apple Pie",
  maturity: "L3",
  params: [{ name: "pies", kind: "scale", default: "1 {pie}", value: "2 {pie}" }],
  choices: [{ path: "syrup", options: ["maple", "sorghum"], option: "sorghum", by: "cook" }],
  card: "## Apple Pie",
  expanded: "# Apple Pie",
  shopping: [],
  issues: [],
};

/** A recipe page that can start a Cook, recording what it was asked to start. */
function startApi(answer: () => Response = () => json({ id: "c1" }, 201)) {
  const started: unknown[] = [];
  const fake: FakeApi = {
    "GET /api/v1/recipes/apple-pie/view": () => json(view),
    "GET /api/v1/cooks/c1": () => json(cook()),
    "POST /api/v1/cooks": async (request) => {
      started.push(await request.json());
      return answer();
    },
  };
  return { fake, started };
}

const serveAt = async (value: string) => {
  fireEvent.change(await screen.findByLabelText("Serve at"), { target: { value } });
};

describe("starting a Cook from a recipe", () => {
  test("starts at the address's scale and choices, and opens focus mode", async () => {
    const api = startApi();
    const query = new URLSearchParams([
      ["param", "pies=2 {pie}"],
      ["choose", "syrup=sorghum"],
    ]);
    const { user, router } = renderAt(`/recipes/apple-pie?${query.toString()}`, api.fake);
    await serveAt("2026-12-25T18:00");
    await user.click(screen.getByRole("button", { name: "Start cooking" }));
    await region("Now");
    expect(router.state.location.pathname).toBe("/cooks/c1");
    expect(api.started).toEqual([
      {
        ref: "apple-pie",
        serveBy: new Date("2026-12-25T18:00").toISOString(),
        params: { pies: "2 {pie}" },
        choose: { syrup: "sorghum" },
      },
    ]);
  });

  test("asks for a time to serve before starting", async () => {
    const api = startApi();
    const { user } = renderAt("/recipes/apple-pie", api.fake);
    await user.click(await screen.findByRole("button", { name: "Start cooking" }));
    expect(api.started).toEqual([]);
  });

  test("says when a Cook couldn't start", async () => {
    const api = startApi(() => json({ status: 500 }, 500));
    const { user, router } = renderAt("/recipes/apple-pie", api.fake);
    await serveAt("2026-12-25T18:00");
    await user.click(screen.getByRole("button", { name: "Start cooking" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't start cooking. Try again.");
    expect(router.state.location.pathname).toBe("/recipes/apple-pie");
  });
});

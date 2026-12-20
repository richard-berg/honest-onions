// Target: apps/web/test/timers.test.tsx
// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const NOW = new Date("2026-12-20T17:00:00.000Z");

const task = (node: string, min: number, max?: number) => ({
  node,
  start: -600,
  end: 0,
  load: 0,
  resources: ["oven"],
  range: max === undefined ? { min } : { min, max },
});
const step = (node: string, text: string) => ({ node, text, ingredients: [], recipe: null });
/** A recorded event, `ago` seconds before `NOW`. */
const event = (type: string, node: string, ago: number) => ({
  id: `${type}-${node}-${String(ago)}`,
  type,
  node,
  text: null,
  at: new Date(NOW.getTime() - ago * 1000).toISOString(),
});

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
    tasks: [task("bake", 600, 720), task("cool", 300)],
    goals: { F: 0, S: 0, O: 0 },
    issues: [],
  },
  steps: [step("bake", "Bake the cake."), step("cool", "Cool the cake.")],
  events,
});

function cookApi(body: unknown = cook(), answer: () => Response = () => json({ id: "e1" }, 201)) {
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

const rang = vi.fn();
const vibrate = vi.fn(() => true);

/** A stand-in for Web Audio, which jsdom lacks: every oscillator start is one ring. */
class FakeAudioContext {
  readonly currentTime = 0;
  readonly destination = {};
  state = "running";
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
  createOscillator() {
    return {
      type: "sine",
      frequency: { value: 0, setValueAtTime: () => undefined },
      connect: (next: unknown) => next,
      start: rang,
      stop: () => undefined,
    };
  }
  createGain() {
    return {
      gain: { value: 1, setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
      connect: (next: unknown) => next,
    };
  }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
  rang.mockClear();
  vibrate.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "vibrate");
});

const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
const timers = () => screen.findByRole("region", { name: "Timers" });
const rows = async () =>
  within(await timers())
    .getAllByRole("listitem")
    .map((li) => li.textContent);
const startIn = async (region: string) =>
  within(await screen.findByRole("region", { name: region })).findByRole("button", { name: "Start timer" });

describe("focus mode timers", () => {
  test("starting a timer records it and counts the step's duration down", async () => {
    const api = cookApi();
    const { user } = renderAt("/cooks/c1", api.fake);
    await user.click(await startIn("Now"));
    expect((await timers()).textContent).toContain("Bake the cake.");
    expect((await timers()).textContent).toMatch(/(10:00|9:59) left/);
    expect(api.posted).toEqual([{ type: "timer-start", node: "bake" }]);
    await pass(60);
    expect((await timers()).textContent).toMatch(/(9:00|8:59|8:58) left/);
  });

  test("a step with a running timer offers no second one", async () => {
    const { user } = renderAt("/cooks/c1", cookApi().fake);
    await user.click(await startIn("Now"));
    await timers();
    expect(
      within(screen.getByRole("region", { name: "Now" })).queryByRole("button", { name: "Start timer" }),
    ).toBeNull();
  });

  test("a step with no task has no timer", async () => {
    const body = { ...cook(), timeline: { ...cook().timeline, tasks: [] } };
    renderAt("/cooks/c1", cookApi(body).fake);
    await screen.findByRole("region", { name: "Now" });
    expect(screen.queryByRole("button", { name: "Start timer" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
  });

  test("a range alerts at the low end and again at the high end, with sound and vibration", async () => {
    const { user } = renderAt("/cooks/c1", cookApi().fake);
    await user.click(await startIn("Now"));
    await timers();
    await pass(590);
    expect(rang).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    await pass(15);
    const first = rang.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect((await timers()).textContent).toContain("Check now.");
    expect((await timers()).textContent).toMatch(/Up to 1:5\d more/);
    await pass(60);
    expect(rang.mock.calls.length).toBe(first);
    await pass(60);
    expect(rang.mock.calls.length).toBeGreaterThan(first);
    expect(vibrate).toHaveBeenCalledTimes(2);
    expect((await timers()).textContent).toContain("Time's up");
    await pass(120);
    expect(vibrate).toHaveBeenCalledTimes(2);
  });

  test("a single duration alerts once", async () => {
    const events = [event("step-done", "bake", 0)];
    const { user } = renderAt("/cooks/c1", cookApi(cook(events)).fake);
    await user.click(await startIn("Now"));
    await timers();
    await pass(310);
    expect((await timers()).textContent).toContain("Time's up");
    await pass(120);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  test("several timers run at once, and stay visible after moving on", async () => {
    const api = cookApi();
    const { user } = renderAt("/cooks/c1", api.fake);
    await user.click(await startIn("Now"));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain("Cool the cake.");
    });
    await user.click(await startIn("Now"));
    await waitFor(async () => {
      expect(await rows()).toHaveLength(2);
    });
    const [first, second] = await rows();
    expect(first).toContain("Bake the cake.");
    expect(second).toContain("Cool the cake.");
  });

  test("a running step can start its timer later", async () => {
    const events = [event("step-start", "bake", 30)];
    const api = cookApi(cook(events));
    const { user } = renderAt("/cooks/c1", api.fake);
    await user.click(await startIn("Running"));
    expect((await timers()).textContent).toContain("Bake the cake.");
    expect(api.posted).toEqual([{ type: "timer-start", node: "bake" }]);
  });

  test("a reload picks running timers up from the Cook's events", async () => {
    const events = [event("timer-start", "bake", 240)];
    renderAt("/cooks/c1", cookApi(cook(events)).fake);
    expect((await timers()).textContent).toMatch(/(6:00|5:59) left/);
  });

  test("a timer that ended while the page was closed says so without ringing", async () => {
    const events = [event("timer-start", "bake", 3600)];
    renderAt("/cooks/c1", cookApi(cook(events)).fake);
    expect((await timers()).textContent).toContain("Time's up");
    await pass(5);
    expect(vibrate).not.toHaveBeenCalled();
    expect(rang).not.toHaveBeenCalled();
  });

  test("Stop records it and removes the timer, and a reload keeps it stopped", async () => {
    const events = [event("timer-start", "bake", 60)];
    const api = cookApi(cook(events));
    const view = renderAt("/cooks/c1", api.fake);
    await view.user.click(within(await timers()).getByRole("button", { name: "Stop" }));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
    });
    expect(api.posted).toEqual([{ type: "timer-stop", node: "bake" }]);
    view.unmount();
    renderAt("/cooks/c1", cookApi(cook([...events, event("timer-stop", "bake", 10)])).fake);
    await screen.findByRole("region", { name: "Now" });
    expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
  });

  test("a timer that doesn't save doesn't start, and says so", async () => {
    const api = cookApi(cook(), () => json({ status: 500 }, 500));
    const { user } = renderAt("/cooks/c1", api.fake);
    await user.click(await startIn("Now"));
    expect((await screen.findByRole("alert")).textContent).toBe("That didn't save. Try again.");
    expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
  });
});

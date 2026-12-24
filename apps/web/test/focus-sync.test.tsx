// Target: apps/web/test/focus-sync.test.tsx
// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const NOW = new Date("2026-12-20T17:00:00.000Z");
const SERVE_BY = "2026-12-20T18:00:00.000Z";
/** The server's clock, five minutes ahead of the device's. */
const AHEAD = 300;

/** A moment `seconds` after the device's `NOW`, as the API writes it. */
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000).toISOString();

const task = (node: string, start: number) => ({
  node,
  start,
  end: start + 600,
  load: 100,
  resources: ["cook"],
  range: { min: 600 },
});
const step = (node: string, text: string) => ({ node, text, ingredients: [], recipe: null });
const event = (type: string, node: string, seconds: number) => ({
  id: `${type}-${node}`,
  type,
  node,
  text: null,
  at: at(seconds),
});

const cook = (events: ReturnType<typeof event>[] = [], issues: string[] = [], now = at(0)) => ({
  id: "c1",
  ref: "sponge-cake",
  version: "sha-256:cake",
  title: "Sponge Cake",
  params: {},
  choose: {},
  serveBy: SERVE_BY,
  mode: "jit",
  kitchen: "typical-us-apartment",
  timeline: {
    mode: "jit",
    tasks: [task("mix", -1800), task("frost", -1200), task("glaze", -600)],
    goals: { F: 0, S: 0, O: 0 },
    issues,
  },
  steps: [step("mix", "Whisk the batter."), step("frost", "Frost the cake."), step("glaze", "Glaze the cake.")],
  events,
  now,
});

const replan = (tasks: ReturnType<typeof task>[], serveBy = SERVE_BY, issues: string[] = []) => ({
  serveBy,
  tasks,
  moved: tasks.map((each) => ({ node: each.node, start: each.start, end: each.end, wasStart: 0, wasEnd: 600 })),
  issues,
});

const COOK = "GET /api/v1/cooks/c1";
const REPLAN = "GET /api/v1/cooks/c1/replan";
const EVENTS = "POST /api/v1/cooks/c1/events";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const region = (name: string) => screen.findByRole("region", { name });
const now = () => screen.getByRole("region", { name: "Now" }).textContent;
const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("one clock decides when an event happened", () => {
  test("a running timer counts on the server's clock", async () => {
    const body = cook([event("timer-start", "mix", AHEAD - 100)], [], at(AHEAD));
    renderAt("/cooks/c1", { [COOK]: () => json(body) });
    expect((await region("Timers")).textContent).toMatch(/8:(20|1\d) left/);
  });

  test("a timer started on this visit begins at the time the server stored", async () => {
    const { user } = renderAt("/cooks/c1", {
      [COOK]: () => json(cook([], [], at(AHEAD))),
      [EVENTS]: () => json({ id: "e1", at: at(AHEAD) }, 201),
    });
    await region("Now");
    await user.click(screen.getByRole("button", { name: "Start timer" }));
    expect((await region("Timers")).textContent).toMatch(/(10:00|9:5\d) left/);
  });
});

describe("only the newest replan is shown", () => {
  test("an older replan that answers last is dropped", async () => {
    let release: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    const fake: FakeApi = {
      [COOK]: () => json(cook()),
      [REPLAN]: () => {
        asked += 1;
        return asked === 1 ? held : json(replan([], "2026-12-20T18:40:00.000Z"));
      },
    };
    const { user } = renderAt("/cooks/c1", fake);
    await region("Now");
    await user.click(screen.getByRole("button", { name: "Replan" }));
    await user.click(screen.getByRole("button", { name: "Replan" }));
    const replanned = await region("Replanned");
    await act(async () => {
      release(json(replan([task("mix", 0)], "2026-12-20T18:10:00.000Z")));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(replanned.textContent).not.toContain(clock("2026-12-20T18:10:00.000Z"));
    expect(replanned.textContent).toContain("Still on time: nothing moves.");
  });
});

describe("a second device", () => {
  test("shows a step finished elsewhere within ten seconds", async () => {
    let events: ReturnType<typeof event>[] = [];
    renderAt("/cooks/c1", { [COOK]: () => json(cook(events)) });
    await region("Now");
    expect(now()).toContain("Whisk the batter.");
    events = [event("step-done", "mix", 5)];
    await pass(10);
    await waitFor(() => {
      expect(now()).toContain("Frost the cake.");
    });
  });

  test("keeps this visit's step when a refetch doesn't have it yet", async () => {
    const { user } = renderAt("/cooks/c1", {
      [COOK]: () => json(cook()),
      [EVENTS]: () => json({ id: "e1", at: at(0) }, 201),
    });
    await region("Now");
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(now()).toContain("Frost the cake.");
    });
    await pass(20);
    expect(now()).toContain("Frost the cake.");
  });

  test("a failed refetch keeps the Cook on screen and tries again", async () => {
    let answer = () => json(cook());
    renderAt("/cooks/c1", { [COOK]: () => answer() });
    await region("Now");
    answer = () => json({ status: 500 }, 500);
    await pass(10);
    expect(now()).toContain("Whisk the batter.");
    answer = () => json(cook([event("step-done", "mix", 15)]));
    await pass(10);
    await waitFor(() => {
      expect(now()).toContain("Frost the cake.");
    });
  });
});

describe("the next step follows the latest replan", () => {
  test("waiting steps are ordered by their replanned starts", async () => {
    const tasks = [task("glaze", 0), task("mix", 600), task("frost", 1200)];
    const { user } = renderAt("/cooks/c1", { [COOK]: () => json(cook()), [REPLAN]: () => json(replan(tasks)) });
    await region("Now");
    await user.click(screen.getByRole("button", { name: "Replan" }));
    await region("Replanned");
    expect(now()).toContain("Glaze the cake.");
    const coming = within(screen.getByRole("region", { name: "Coming up" })).getAllByRole("listitem");
    expect(coming.map((li) => li.textContent)).toEqual(["Whisk the batter.", "Frost the cake."]);
  });
});

describe("the timeline's warnings", () => {
  test("the Cook's issues are listed", async () => {
    renderAt("/cooks/c1", { [COOK]: () => json(cook([], ["glaze: ends 5 min after serving"])) });
    expect((await region("Problems")).textContent).toContain("glaze: ends 5 min after serving");
  });

  test("a replan's issues are listed with it", async () => {
    const broken = replan([], SERVE_BY, ["frost: outside your availability"]);
    const { user } = renderAt("/cooks/c1", { [COOK]: () => json(cook()), [REPLAN]: () => json(broken) });
    await region("Now");
    await user.click(screen.getByRole("button", { name: "Replan" }));
    expect((await region("Replanned")).textContent).toContain("frost: outside your availability");
  });
});

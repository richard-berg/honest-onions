// Target: apps/web/test/focus-replan.test.tsx
// @vitest-environment jsdom
import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

const NOW = new Date("2026-12-20T17:00:00.000Z");
const SERVE_BY = "2026-12-20T18:00:00.000Z";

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

const cook = (events: ReturnType<typeof event>[] = [], tasks = [task("bake", 600, 720), task("cool", 300)]) => ({
  id: "c1",
  ref: "sponge-cake",
  version: "sha-256:cake",
  title: "Sponge Cake",
  params: {},
  choose: {},
  serveBy: SERVE_BY,
  mode: "jit",
  kitchen: "typical-us-apartment",
  timeline: { mode: "jit", tasks, goals: { F: 0, S: 0, O: 0 }, issues: [] },
  steps: [step("bake", "Bake the cake."), step("cool", "Cool the cake.")],
  events,
});

const late = {
  serveBy: "2026-12-20T18:25:00.000Z",
  tasks: [],
  moved: [{ node: "cool", start: 900, end: 1500, wasStart: -600, wasEnd: 0 }],
  issues: [],
};
const onTime = { serveBy: SERVE_BY, tasks: [], moved: [], issues: [] };

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const REPLAN = "GET /api/v1/cooks/c1/replan";
const api = (body: unknown = cook(), replan: () => Response = () => json(late)): FakeApi => ({
  "GET /api/v1/cooks/c1": () => json(body),
  [REPLAN]: replan,
  "POST /api/v1/cooks/c1/events": () => json({ id: "e1" }, 201),
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
const replans = (requests: string[]) => requests.filter((request) => request === REPLAN).length;
const replanned = () => screen.findByRole("region", { name: "Replanned" });

describe("replanning in focus mode", () => {
  test("Replan shows the new serve time and each step that moved, at its new time", async () => {
    const { user, requests } = renderAt("/cooks/c1", api());
    await user.click(await screen.findByRole("button", { name: "Replan" }));
    const region = await replanned();
    expect(region.textContent).toContain(`New serve time: ${clock(late.serveBy)}`);
    const moved = within(region).getAllByRole("listitem");
    expect(moved).toHaveLength(1);
    expect(moved[0]?.textContent).toContain("Cool the cake.");
    expect(moved[0]?.textContent).toContain(clock("2026-12-20T18:15:00.000Z"));
    expect(replans(requests)).toBe(1);
  });

  test("says so when nothing moves", async () => {
    const { user } = renderAt(
      "/cooks/c1",
      api(cook(), () => json(onTime)),
    );
    await user.click(await screen.findByRole("button", { name: "Replan" }));
    expect((await replanned()).textContent).toContain("Still on time: nothing moves.");
  });

  test("replans by itself, once, when a running step passes its longest time", async () => {
    const { requests } = renderAt("/cooks/c1", api(cook([event("step-start", "bake", 700)])));
    await screen.findByRole("region", { name: "Running" });
    expect(replans(requests)).toBe(0);
    await pass(30);
    expect(await replanned()).toBeDefined();
    expect(replans(requests)).toBe(1);
    await pass(120);
    expect(replans(requests)).toBe(1);
  });

  test("a running step with no longest time passes at its shortest", async () => {
    const tasks = [task("bake", 600), task("cool", 300)];
    const { requests } = renderAt("/cooks/c1", api(cook([event("step-start", "bake", 590)], tasks)));
    await screen.findByRole("region", { name: "Running" });
    expect(replans(requests)).toBe(0);
    await pass(20);
    expect(replans(requests)).toBe(1);
  });

  test("a step that only has a running timer is running too", async () => {
    const { requests } = renderAt("/cooks/c1", api(cook([event("timer-start", "bake", 800)])));
    await screen.findByRole("region", { name: "Now" });
    await pass(2);
    expect(replans(requests)).toBe(1);
  });

  test("a finished step never replans", async () => {
    const events = [event("step-start", "bake", 800), event("step-done", "bake", 10)];
    const { requests } = renderAt("/cooks/c1", api(cook(events)));
    await screen.findByRole("region", { name: "Now" });
    await pass(30);
    expect(replans(requests)).toBe(0);
  });

  test("explains a replan that fails", async () => {
    const { user } = renderAt(
      "/cooks/c1",
      api(cook(), () => json({ status: 500 }, 500)),
    );
    await user.click(await screen.findByRole("button", { name: "Replan" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't replan. Try again.");
  });
});

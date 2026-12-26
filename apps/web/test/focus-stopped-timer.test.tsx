// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as alarm from "../src/ui/alarm.ts";
import { json, renderAt } from "./render.tsx";

const serveBy = "2026-12-20T18:00:00.000Z";
const task = { node: "mix", start: -8, end: 0, load: 100, resources: ["cook"], range: { min: 3, max: 8 } };
const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

beforeEach(() => {
  // Only advance the Cook's clock and polling intervals by hand. Leave user-event's timeouts alone.
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-20T17:00:00.000Z"));
  vi.spyOn(alarm, "ring");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function startTimer() {
  const posted: unknown[] = [];
  const replan = vi.fn(() => json({ serveBy, tasks: [task], moved: [], issues: [] }));
  const { user } = renderAt("/cooks/c1", {
    "GET /api/v1/cooks/c1": () =>
      json({
        id: "c1",
        ref: "batter",
        version: "sha-256:batter",
        title: "Batter",
        params: {},
        choose: {},
        serveBy,
        mode: "jit",
        kitchen: "typical-us-apartment",
        timeline: { mode: "jit", tasks: [task], goals: { F: 0, S: 0, O: 0 }, issues: [] },
        steps: [{ node: "mix", text: "Mix the batter.", ingredients: [], recipe: null }],
        events: [],
        now: new Date().toISOString(),
      }),
    "POST /api/v1/cooks/c1/events": async (request) => {
      posted.push(await request.json());
      return json({ id: String(posted.length), at: new Date().toISOString() }, 201);
    },
    "GET /api/v1/cooks/c1/replan": replan,
  });

  await user.click(await screen.findByRole("button", { name: "Start timer" }));
  const stop = async () => {
    await user.click(await screen.findByRole("button", { name: "Stop" }));
    expect(screen.queryByRole("region", { name: "Timers" })).toBeNull();
    expect(posted).toEqual([
      { type: "timer-start", node: "mix" },
      { type: "timer-stop", node: "mix" },
    ]);
  };
  return { user, stop, replan };
}

test("stopping a timer silences it but the unfinished step replans once at its maximum", async () => {
  const { stop, replan } = await startTimer();
  await pass(4);
  expect(alarm.ring).toHaveBeenCalledTimes(1);
  await stop();
  await pass(3);
  expect(replan).not.toHaveBeenCalled();
  await pass(1);
  expect(replan).toHaveBeenCalledTimes(1);
  await pass(20);
  expect(replan).toHaveBeenCalledTimes(1);
  expect(alarm.ring).toHaveBeenCalledTimes(1);
});

test("finishing the step after stopping its timer prevents an automatic replan", async () => {
  const { user, stop, replan } = await startTimer();
  await pass(1);
  await stop();
  await user.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("All done.");
  await pass(20);
  expect(replan).not.toHaveBeenCalled();
  expect(alarm.ring).not.toHaveBeenCalled();
});

// Target: apps/web/test/focus-warnings.test.tsx
// @vitest-environment jsdom
import { localReferenceId } from "@honestonions/recipe-schema";
import { screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt, type FakeApi } from "./render.tsx";

// Focus mode shows a step's endpoint warnings, on the current step and on running ones.

const task = (node: string, load: number) => ({
  node,
  start: -600,
  end: 0,
  load,
  resources: load > 0 ? ["cook"] : [localReferenceId("e", "oven")],
  kind: "step" as const,
  range: { min: 600 },
});

const cook = (events: { id: string; type: string; node: string; text: null; at: string }[]) => ({
  id: "c1",
  ref: "custard",
  version: "sha-256:custard",
  title: "Custard",
  params: {},
  choose: {},
  serveBy: "2026-12-20T18:00:00.000Z",
  mode: "jit",
  kitchen: "typical-us-apartment",
  timeline: { mode: "jit", tasks: [task("set", 0), task("whip", 100)], goals: { F: 0, S: 0, O: 0 }, issues: [] },
  steps: [
    { node: "set", text: "Bake the custard.", ingredients: [], recipe: null, warnings: ["too far: cracks"] },
    {
      node: "whip",
      text: "Whip the cream.",
      ingredients: [],
      recipe: null,
      warnings: ["not far enough: slumps", "too far: grainy"],
    },
  ],
  events,
});

const api = (body: unknown): FakeApi => ({ "GET /api/v1/cooks/c1": () => json(body) });

describe("focus mode warnings", () => {
  test("shows the current step's warnings", async () => {
    renderAt("/cooks/c1", api(cook([])));
    const now = await screen.findByRole("region", { name: "Now" });
    expect(now.textContent).toContain("too far: cracks");
    expect(now.textContent).not.toContain("grainy");
  });

  test("keeps a running step's warnings in view", async () => {
    const started = {
      id: "e1",
      type: "step-start",
      node: "set",
      text: null,
      at: "2026-12-20T17:00:00.000Z",
    };
    renderAt("/cooks/c1", api(cook([started])));
    const running = await screen.findByRole("region", { name: "Running" });
    expect(running.textContent).toContain("too far: cracks");
    const now = screen.getByRole("region", { name: "Now" });
    expect(now.textContent).toContain("not far enough: slumps");
    expect(now.textContent).toContain("too far: grainy");
  });
});

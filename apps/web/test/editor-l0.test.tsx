// @vitest-environment jsdom
import { isDeepStrictEqual } from "node:util";
import { FORMAT, Version } from "@honestonions/recipe-schema";
import { configure, getConfig, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const version = Version.parse({
  format: FORMAT,
  implementation: {
    id: "toast-l0",
    name: "Toast",
    maturity: "L0",
    raw_ingredients: ["2 slices bread", "Butter to taste"],
    produces: [{ port: "out", product: "toast" }],
    params: {},
    nodes: [
      { id: "step-1", kind: "op", technique: "step", text: "Toast the bread." },
      { id: "step-2", kind: "op", technique: "step", text: "Butter it.", after: ["step-1"] },
    ],
    outputs: { out: { from: "step-2" } },
  },
  parents: [],
  lock: {},
});

const originalStrictMode = getConfig().reactStrictMode;
afterEach(() => {
  configure({ reactStrictMode: originalStrictMode });
});

test.each([false, true])(
  "appending steps to an L0 import keeps the chain and raw ingredients through undo and save (Strict Mode %s)",
  async (reactStrictMode) => {
    configure({ reactStrictMode });
    const target = `sha-256:${"a".repeat(64)}`;
    const checked: Promise<unknown>[] = [];
    const saved: Promise<unknown>[] = [];
    const { user } = renderAt("/recipes/toast/edit", {
      "GET /api/v1/recipes/toast": () =>
        json({ ref: "toast", target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
      "POST /api/v1/recipes/toast/check": (request) => {
        checked.push(request.json());
        return json({ issues: [], findings: [] });
      },
      "POST /api/v1/recipes/toast/versions": (request) => {
        saved.push(request.json());
        return json({ id: `sha-256:${"b".repeat(64)}`, seq: 2 }, 201);
      },
    });

    const add = await screen.findByRole("button", { name: "Add a step" });
    await user.click(add);
    await user.click(add);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });

    const drafts = (await Promise.all(checked)).map((body) => Version.parse(body));
    for (const { implementation } of drafts) {
      expect(implementation.maturity).toBe("L0");
      expect(implementation.raw_ingredients).toEqual(version.implementation.raw_ingredients);
    }

    // Strict Mode can repeat a check. Undo returns to an earlier draft after a different one.
    const changes = drafts.filter((draft, index) => !isDeepStrictEqual(draft, drafts[index - 1]));
    const original = version.implementation.nodes;
    const three = [...original, { id: "step", kind: "op", after: ["step-2"] }];
    const four = [...three, { id: "step-3", kind: "op", after: ["step"] }];
    expect(changes.map((draft) => draft.implementation.nodes)).toMatchObject([original, three, four, three]);
    expect(changes.at(-1)).toEqual(changes[1]);
    expect(Version.parse(await saved[0])).toEqual(changes.at(-1));
  },
);

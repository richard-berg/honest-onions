// Target: apps/web/test/use-write.test.tsx
// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { useWrite } from "../src/ui/useWrite.ts";
import { json, renderAt } from "./render.tsx";

/** A write the test finishes by hand. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const start = () => renderHook(() => useWrite());

describe("running a write", () => {
  test("starts with nothing saving and nothing to say", () => {
    const { result } = start();
    expect(result.current.saving).toBe(false);
    expect(result.current.message).toBeUndefined();
  });

  test("is saving until the write ends, and says nothing when it succeeds", async () => {
    const { result } = start();
    const send = held<string | undefined>();
    act(() => {
      void result.current.write(() => send.promise, "Didn't work.");
    });
    expect(result.current.saving).toBe(true);
    await act(async () => {
      send.resolve(undefined);
      await send.promise;
    });
    expect(result.current.saving).toBe(false);
    expect(result.current.message).toBeUndefined();
  });

  test("says what a refused write answered", async () => {
    const { result } = start();
    await act(() => result.current.write(() => Promise.resolve("Refused."), "Didn't work."));
    expect(result.current.message).toBe("Refused.");
    expect(result.current.saving).toBe(false);
  });

  test("says the failure words when the write throws", async () => {
    const { result } = start();
    await act(() => result.current.write(() => Promise.reject(new Error("offline")), "Didn't work."));
    expect(result.current.message).toBe("Didn't work.");
    expect(result.current.saving).toBe(false);
  });

  test("clears the last message when the next write starts", async () => {
    const { result } = start();
    await act(() => result.current.write(() => Promise.resolve("Refused."), "Didn't work."));
    const send = held<string | undefined>();
    act(() => {
      void result.current.write(() => send.promise, "Didn't work.");
    });
    expect(result.current.message).toBeUndefined();
    await act(async () => {
      send.resolve(undefined);
      await send.promise;
    });
  });
});

test.each([
  "pages/cook.tsx",
  "pages/edit.tsx",
  "pages/grocery.tsx",
  "pages/import.tsx",
  "pages/invite.tsx",
  "pages/members.tsx",
  "pages/recipe.tsx",
  "pages/sign-in.tsx",
  "ui/convert.tsx",
  "ui/layout.tsx",
])("%s runs its write through the shared hook", (file) => {
  const source = readFileSync(join(import.meta.dirname, "../src", file), "utf8");
  expect(source).toMatch(/useWrite\(\)/);
});

const version = Version.parse({
  format: "recipe-graph/2.0",
  implementation: {
    id: "toast",
    name: "Toast",
    params: {},
    produces: [{ port: "out", product: localReferenceId("p", "toast") }],
    nodes: [
      {
        id: "butter",
        kind: "use",
        product: localReferenceId("p", "butter"),
        qty: "1 {recipe}",
        measured: "after",
        select: { implementation: "butter" },
      },
      { id: "spread", kind: "op", technique: localReferenceId("t", "spread"), in: ["butter"], text: "Butter it." },
    ],
    outputs: { out: { from: "spread" } },
  },
  parents: [],
  lock: { butter: `sha-256:${"b".repeat(64)}` },
});

test("the editor offers no save while a sub-recipe is being inlined", async () => {
  const inlined = held<Response>();
  const view = renderAt("/recipes/toast/edit", {
    "GET /api/v1/recipes/toast": () =>
      json({
        ref: "toast",
        target: `sha-256:${"a".repeat(64)}`,
        seq: 1,
        updatedAt: "2026-12-20T00:00:00.000Z",
        version,
      }),
    "POST /api/v1/recipes/toast/check": () => json({ issues: [], findings: [] }),
    "POST /api/v1/recipes/toast/inline": () => inlined.promise,
  });
  await view.user.click(await screen.findByRole("button", { name: "Inline butter" }));
  await view.user.type(screen.getByRole("textbox", { name: "Step 1 (spread)" }), " Well.");
  await view.user.tab();
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);
  inlined.resolve(json({ title: "No", status: 422 }, 422));
  await waitFor(() => {
    expect(save.disabled).toBe(false);
  });
});

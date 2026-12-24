// Target: apps/api/test/openrouter-timeout.test.ts
import { describe, expect, test } from "vitest";
import { createOpenRouterProvider } from "../src/llm/openrouter.ts";

const request = { model: "some-model", system: "Convert.", messages: [{ role: "user" as const, content: "soup" }] };

/** A `fetch` that never answers: it settles only when its signal aborts, as the real one does. */
const hung = (_input: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) {
      reject(new Error("no signal"));
      return;
    }
    signal.addEventListener("abort", () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    });
  });

describe("an OpenRouter call", () => {
  test("is given up after its time limit", async () => {
    const provider = createOpenRouterProvider({ apiKey: "test-key", fetch: hung, timeoutMs: 20 });
    await expect(provider.complete(request)).rejects.toThrow(/timeout/i);
  });

  test("has a time limit unless told otherwise", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const provider = createOpenRouterProvider({
      apiKey: "test-key",
      fetch: (_input, init) => {
        signals.push(init?.signal);
        return Promise.resolve(new Response("", { status: 500 }));
      },
    });
    await expect(provider.complete(request)).rejects.toThrow("500");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
});

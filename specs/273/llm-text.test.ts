// Target: apps/api/test/llm-text.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createAnthropicProvider } from "../src/llm/anthropic.ts";
import { createFakeProvider } from "../src/llm/fake.ts";
import { createLlm, LlmCapExceededError, LlmUnknownModelError } from "../src/llm/llm.ts";
import { createOpenRouterProvider } from "../src/llm/openrouter.ts";

const ONE = "00000000-0000-4000-8000-000000000001";
const usage = { inputTokens: 10, outputTokens: 5, costMicroUsd: 40 };

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function setup(replies: readonly (string | Error)[], monthlyCapMicroUsd = 1_000) {
  const database = await server.freshDatabase();
  const provider = createFakeProvider(replies, usage);
  const now = new Date("2027-01-15T12:00:00Z");
  const llm = createLlm({ db: database.db, providers: { fake: provider }, monthlyCapMicroUsd, now: () => now });
  const ask = (model = "fake:small") =>
    llm.text({ namespace: ONE, model, system: "Convert.", messages: [{ role: "user", content: "soup" }] });
  const calls = () => withNamespace(database.db, ONE, (tx) => tx.select().from(schema.llmCalls));
  return { provider, ask, calls };
}

describe("Llm.text", () => {
  test("returns the reply as written and its cost, and logs the call", async () => {
    const { provider, ask, calls } = await setup(["not JSON, and that's fine"]);
    expect(await ask()).toEqual({ text: "not JSON, and that's fine", costMicroUsd: 40 });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({
      model: "small",
      system: "Convert.",
      messages: [{ role: "user", content: "soup" }],
    });
    expect(provider.requests[0]?.schema).toBeUndefined();
    expect(await calls()).toMatchObject([{ namespaceId: ONE, model: "fake:small", ...usage }]);
  });

  test("refuses a call once the monthly cap is spent", async () => {
    const { provider, ask } = await setup(["a", "b"], 40);
    await ask();
    await expect(ask()).rejects.toThrow(LlmCapExceededError);
    expect(provider.requests).toHaveLength(1);
  });

  test("refuses a model with no configured provider", async () => {
    const { provider, ask } = await setup(["a"]);
    await expect(ask("other:small")).rejects.toThrow(LlmUnknownModelError);
    expect(provider.requests).toEqual([]);
  });
});

const request = { model: "some-model", system: "Convert.", messages: [{ role: "user" as const, content: "soup" }] };

/** A `fetch` that records the JSON body sent and answers with `reply`. No network. */
function fakeFetch(reply: object) {
  const sent: Record<string, unknown>[] = [];
  const fetch = (_input: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(typeof init?.body === "string" ? init.body : "null") as Record<string, unknown>);
    return Promise.resolve(Response.json(reply));
  };
  return { fetch, sent };
}

describe("a request without a schema", () => {
  test("asks Anthropic for no structured output", async () => {
    const { fetch, sent } = fakeFetch({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "some-model",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "hi" }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const prices = { "some-model": { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 1_000_000 } };
    const provider = createAnthropicProvider({ apiKey: "test-key", prices, fetch });
    expect(await provider.complete(request)).toMatchObject({ text: "hi" });
    expect(sent[0]).toMatchObject({ model: "some-model", system: "Convert." });
    expect(sent[0]).not.toHaveProperty("output_config");
  });

  test("asks OpenRouter for no response format", async () => {
    const { fetch, sent } = fakeFetch({
      choices: [{ message: { content: "hi" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.000001 },
    });
    const provider = createOpenRouterProvider({ apiKey: "test-key", fetch });
    expect(await provider.complete(request)).toMatchObject({ text: "hi" });
    expect(sent[0]).toMatchObject({ model: "some-model" });
    expect(sent[0]).not.toHaveProperty("response_format");
  });
});

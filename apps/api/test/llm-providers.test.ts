// Target: apps/api/test/llm-providers.test.ts
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createAnthropicProvider } from "../src/llm/anthropic.ts";
import { createOpenRouterProvider } from "../src/llm/openrouter.ts";
import { providersFromEnv } from "../src/llm/providers.ts";

const request = {
  model: "some-model",
  system: "Convert.",
  messages: [{ role: "user" as const, content: "soup" }],
  schema: z.object({ title: z.string() }),
};
const prices = { "some-model": { inputMicroUsdPerMTok: 2_000_000, outputMicroUsdPerMTok: 10_000_000 } };

/** A `fetch` that records what was sent and answers with `body`. No network. */
function fakeFetch(body: object, status = 200) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(typeof init?.body === "string" ? init.body : "null") as Record<string, unknown>,
    });
    return Promise.resolve(Response.json(body, { status }));
  };
  return { fetch, sent };
}

const message = (stopReason: string, content: object[]) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "some-model",
  stop_reason: stopReason,
  content,
  usage: { input_tokens: 1000, output_tokens: 101 },
});

describe("the Anthropic provider", () => {
  test("asks for structured output and prices the tokens", async () => {
    const { fetch, sent } = fakeFetch(message("end_turn", [{ type: "text", text: '{"title":"Soup"}' }]));
    const provider = createAnthropicProvider({ apiKey: "test-key", prices, fetch });
    expect(await provider.complete(request)).toEqual({
      text: '{"title":"Soup"}',
      inputTokens: 1000,
      outputTokens: 101,
      costMicroUsd: 3010,
    });
    expect(sent[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = sent[0]?.headers;
    expect(headers?.get("x-api-key") ?? headers?.get("authorization")).toContain("test-key");
    expect(sent[0]?.body).toMatchObject({
      model: "some-model",
      system: "Convert.",
      messages: request.messages,
      output_config: {
        format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["title"] } },
      },
    });
    expect(sent[0]?.body).not.toHaveProperty("tool_choice");
    expect(sent[0]?.body).not.toHaveProperty("temperature");
  });

  test("a refusal has no text, and still costs", async () => {
    const { fetch } = fakeFetch(message("refusal", []));
    const provider = createAnthropicProvider({ apiKey: "test-key", prices, fetch });
    expect(await provider.complete(request)).toMatchObject({ text: "", costMicroUsd: 3010 });
  });

  test("a model with no price is refused before any request", async () => {
    const { fetch, sent } = fakeFetch(message("end_turn", []));
    const provider = createAnthropicProvider({ apiKey: "test-key", prices, fetch });
    await expect(provider.complete({ ...request, model: "unpriced" })).rejects.toThrow("unpriced");
    expect(sent).toEqual([]);
  });

  test("an HTTP error rejects, without retrying", async () => {
    const { fetch, sent } = fakeFetch({ type: "error", error: { type: "overloaded_error", message: "busy" } }, 529);
    const provider = createAnthropicProvider({ apiKey: "test-key", prices, fetch });
    await expect(provider.complete(request)).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });
});

describe("the OpenRouter provider", () => {
  const reply = {
    choices: [{ message: { role: "assistant", content: '{"title":"Soup"}' } }],
    usage: { prompt_tokens: 1000, completion_tokens: 101, cost: 0.000123 },
  };

  test("asks for structured output and takes the cost OpenRouter reports", async () => {
    const { fetch, sent } = fakeFetch(reply);
    const provider = createOpenRouterProvider({ apiKey: "test-key", fetch });
    expect(await provider.complete(request)).toEqual({
      text: '{"title":"Soup"}',
      inputTokens: 1000,
      outputTokens: 101,
      costMicroUsd: 123,
    });
    expect(sent[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer test-key");
    expect(sent[0]?.body).toMatchObject({
      model: "some-model",
      messages: [{ role: "system", content: "Convert." }, ...request.messages],
      response_format: { type: "json_schema", json_schema: { name: "output", schema: { type: "object" } } },
      usage: { include: true },
    });
  });

  test("a null content is an empty text", async () => {
    const { fetch } = fakeFetch({ ...reply, choices: [{ message: { role: "assistant", content: null } }] });
    const provider = createOpenRouterProvider({ apiKey: "test-key", fetch });
    expect(await provider.complete(request)).toMatchObject({ text: "" });
  });

  test("an HTTP error or a reply without a cost rejects", async () => {
    const failing = createOpenRouterProvider({ apiKey: "test-key", fetch: fakeFetch({}, 500).fetch });
    await expect(failing.complete(request)).rejects.toThrow("500");
    const free = { ...reply, usage: { prompt_tokens: 1, completion_tokens: 1 } };
    const costless = createOpenRouterProvider({ apiKey: "test-key", fetch: fakeFetch(free).fetch });
    await expect(costless.complete(request)).rejects.toThrow();
  });
});

describe("providersFromEnv", () => {
  test("offers only the providers that have a key", () => {
    expect(Object.keys(providersFromEnv({}, { prices }))).toEqual([]);
    expect(Object.keys(providersFromEnv({ ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "k" }, { prices }))).toEqual([
      "openrouter",
    ]);
    const both = providersFromEnv({ ANTHROPIC_API_KEY: "a", OPENROUTER_API_KEY: "o" }, { prices });
    expect(Object.keys(both).sort()).toEqual(["anthropic", "openrouter"]);
  });
});

// OpenRouter: any of its models over one OpenAI-shaped endpoint, with the cost it reports for the call.
import { z } from "zod";
import type { LlmProvider, ProviderRequest, ProviderResponse } from "./llm.ts";

/** The parts of OpenRouter's reply the adapter uses; a missing cost rejects, since an unpriced call can't be capped. */
const Reply = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number(), cost: z.number() }),
});

/** A provider that asks OpenRouter for one structured reply. `fetch` is for tests; the global one is used otherwise. */
export function createOpenRouterProvider(options: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): LlmProvider {
  const send = options.fetch ?? fetch;
  // A conversion reply can take minutes, reasoning included; a conversion silent for 10 counts as interrupted.
  const timeoutMs = options.timeoutMs ?? 9 * 60_000;

  return {
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      const response = await send("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: request.model,
          // Reasoning counts too: conversion replies have needed 27,000 (#566).
          max_tokens: 64_000,
          messages: [{ role: "system", content: request.system }, ...request.messages],
          // Without a schema the reply is free-form, so nothing asks OpenRouter for structured output.
          ...(request.schema === undefined
            ? {}
            : {
                response_format: {
                  type: "json_schema",
                  json_schema: { name: "output", strict: true, schema: z.toJSONSchema(request.schema) },
                },
              }),
          usage: { include: true },
        }),
      });
      if (!response.ok) throw new Error(`OpenRouter answered with status ${response.status}`);

      const body: unknown = await response.json();
      const reply = Reply.parse(body);
      const choice = reply.choices[0];
      if (choice === undefined) throw new Error("OpenRouter answered without a choice");

      // OpenRouter reports USD in a float; rounding to a micro-dollar keeps the log an integer.
      return {
        text: choice.message.content ?? "",
        inputTokens: reply.usage.prompt_tokens,
        outputTokens: reply.usage.completion_tokens,
        costMicroUsd: Math.ceil(Math.round(reply.usage.cost * 1e9) / 1000),
      };
    },
  };
}

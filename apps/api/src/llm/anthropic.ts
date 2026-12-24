// Anthropic (Claude) through the official SDK's structured outputs, priced from a table the operator keeps.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { LlmProvider, ProviderRequest, ProviderResponse } from "./llm.ts";

/** What a model costs per million input and output tokens, in millionths of a US dollar. */
export type Prices = Readonly<Record<string, { inputMicroUsdPerMTok: number; outputMicroUsdPerMTok: number }>>;

/** A provider that asks Claude for one structured reply. `fetch` is for tests; the SDK's own is used otherwise. */
export function createAnthropicProvider(options: {
  apiKey: string;
  prices: Prices;
  fetch?: typeof fetch;
}): LlmProvider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    maxRetries: 0,
    timeout: 5 * 60_000,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  return {
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      const price = options.prices[request.model];
      if (price === undefined) throw new Error(`no price is set for model ${request.model}`);

      const message = await client.messages.create({
        model: request.model,
        max_tokens: 16000,
        system: request.system,
        messages: [...request.messages],
        // Without a schema the reply is free-form, so nothing asks Claude for structured output.
        ...(request.schema === undefined ? {} : { output_config: { format: zodOutputFormat(request.schema) } }),
      });

      // A refusal carries no text, but it was still paid for.
      const text =
        message.stop_reason === "refusal"
          ? ""
          : message.content
              .filter((block) => block.type === "text")
              .map((block) => block.text)
              .join("");

      return {
        text,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        costMicroUsd: Math.ceil(
          (message.usage.input_tokens * price.inputMicroUsdPerMTok +
            message.usage.output_tokens * price.outputMicroUsdPerMTok) /
            1e6,
        ),
      };
    },
  };
}

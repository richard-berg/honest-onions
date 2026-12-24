import * as z from "zod";
import type { Complete } from "./pipeline.ts";

const responseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
  usage: z.object({ cost: z.number().nonnegative() }),
});

/**
 * Output tokens a reply may use, its reasoning included. Conversion replies have needed 27,000, and a model that
 * reasons past the limit answers nothing (#566).
 */
const MAX_TOKENS = 64_000;

/** A model on OpenRouter (any id it lists). `fetch` is passed in so tests don't touch the network. */
export function openRouter(options: { apiKey: string; model: string; fetch: typeof globalThis.fetch }): Complete {
  return async (messages) => {
    const response = await options.fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: options.model,
        messages,
        temperature: 0,
        max_tokens: MAX_TOKENS,
        response_format: { type: "json_object" },
        usage: { include: true },
      }),
    });
    if (!response.ok) {
      throw new Error(`OpenRouter: HTTP ${String(response.status)}: ${(await response.text()).slice(0, 300)}`);
    }
    const body = responseSchema.parse(await response.json());
    return { text: body.choices[0]?.message.content ?? "", costUsd: body.usage.cost };
  };
}

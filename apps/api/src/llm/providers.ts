// The providers the environment configures: a key that is set and not empty turns its provider on.
import { createAnthropicProvider, type Prices } from "./anthropic.ts";
import type { LlmProvider } from "./llm.ts";
import { createOpenRouterProvider } from "./openrouter.ts";

/** The providers whose API key `env` holds; an empty key counts as no key. */
export function providersFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: { prices: Prices; fetch?: typeof fetch },
): Record<string, LlmProvider> {
  const fetchOption = options.fetch === undefined ? {} : { fetch: options.fetch };
  const providers: Record<string, LlmProvider> = {};

  const anthropicKey = env["ANTHROPIC_API_KEY"];
  if (anthropicKey !== undefined && anthropicKey !== "") {
    providers["anthropic"] = createAnthropicProvider({ apiKey: anthropicKey, prices: options.prices, ...fetchOption });
  }

  const openRouterKey = env["OPENROUTER_API_KEY"];
  if (openRouterKey !== undefined && openRouterKey !== "") {
    providers["openrouter"] = createOpenRouterProvider({ apiKey: openRouterKey, ...fetchOption });
  }

  return providers;
}

// The conversion worker as the environment configures it (ADR-006): the `provider:model` id conversions are queued
// on, the prices an Anthropic model is metered by, the household's monthly cap, and the task that runs a queued
// conversion. Every error names the variable that is wrong, never a value it holds.
import type { Complete } from "@honestonions/conversion";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { conversionTasks } from "./conversion.ts";
import type { Prices } from "./llm/anthropic.ts";
import { createLlm, type LlmMessage } from "./llm/llm.ts";
import { providersFromEnv } from "./llm/providers.ts";

/** The price table `LLM_PRICES` holds, keyed by a model id without its provider. */
const PricesSchema = z.record(
  z.string(),
  z.object({ inputMicroUsdPerMTok: z.number(), outputMicroUsdPerMTok: z.number() }),
);

/** A variable's text, or `undefined` when it is unset or empty: an empty key counts as no key. */
function textOf(value: string | undefined): string | undefined {
  const text = value?.trim() ?? "";
  return text === "" ? undefined : text;
}

/** `LLM_PRICES` as the providers price their calls; unset means no model is priced. */
function pricesOf(value: string | undefined): Prices {
  const text = textOf(value);
  if (text === undefined) return {};
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("LLM_PRICES must be a JSON object of model prices");
  }
  const parsed = PricesSchema.safeParse(json);
  if (!parsed.success) throw new Error("LLM_PRICES must be a JSON object of model prices");
  return parsed.data;
}

/** `LLM_MONTHLY_CAP_USD` in millionths of a dollar, the unit `createLlm` counts a cap in. */
function capMicroUsdOf(value: string | undefined): number {
  const text = textOf(value);
  const dollars = text === undefined ? Number.NaN : Number(text);
  if (!Number.isFinite(dollars) || dollars < 0)
    throw new Error("LLM_MONTHLY_CAP_USD must be a number of dollars, 0 or more");
  return dollars * 1_000_000;
}

/**
 * The conversion worker `env` configures, or `undefined` when it names no model. `now` is the clock a cap counts
 * from; `fetch` is for tests, and the providers' own otherwise.
 */
export function conversionFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: { db: NodePgDatabase; now: () => Date; fetch?: typeof fetch },
): { model: string; tasks: ReturnType<typeof conversionTasks> } | undefined {
  const model = textOf(env["LLM_CONVERSION_MODEL"]);
  if (model === undefined) return undefined;

  const monthlyCapMicroUsd = capMicroUsdOf(env["LLM_MONTHLY_CAP_USD"]);
  const prices = pricesOf(env["LLM_PRICES"]);

  // The id is `provider:model`, split at the first colon so a model id may hold colons of its own.
  const colon = model.indexOf(":");
  const provider = colon < 0 ? "" : model.slice(0, colon);
  const name = colon < 0 ? "" : model.slice(colon + 1);
  const providers = providersFromEnv(env, options.fetch === undefined ? { prices } : { prices, fetch: options.fetch });
  if (colon < 0 || !Object.hasOwn(providers, provider)) {
    throw new Error("LLM_CONVERSION_MODEL must name a configured provider and model");
  }
  // Anthropic's replies are metered from the operator's table, so its model needs a price to log a cost.
  if (provider === "anthropic" && !Object.hasOwn(prices, name)) {
    throw new Error("LLM_PRICES must price the Anthropic model LLM_CONVERSION_MODEL names");
  }

  const llm = createLlm({ db: options.db, providers, monthlyCapMicroUsd, now: options.now });

  /** One pipeline stage's call: the systems' text joined, and the other turns in order. */
  const complete =
    (namespaceId: string, askedModel: string): Complete =>
    async (messages) => {
      const systems: string[] = [];
      const turns: LlmMessage[] = [];
      for (const message of messages) {
        if (message.role === "system") systems.push(message.content);
        else turns.push({ role: message.role, content: message.content });
      }
      const reply = await llm.text({
        namespace: namespaceId,
        model: askedModel,
        system: systems.join("\n\n"),
        messages: turns,
      });
      return { text: reply.text, costUsd: reply.costMicroUsd / 1_000_000 };
    };

  return { model, tasks: conversionTasks(options.db, { complete }) };
}

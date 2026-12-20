// The one interface the conversion pipeline calls (ADR-006): whichever provider a model id names answers, and every
// call is priced and logged against its namespace's monthly cap.
import { schema, withNamespace } from "@honestonions/db";
import { and, eq, gte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { z } from "zod";

/** One turn of the conversation, in order. */
export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

/** What a provider is asked for: a reply that should be JSON matching `schema`, or a free-form one when absent. */
export interface ProviderRequest {
  model: string;
  system: string;
  messages: readonly LlmMessage[];
  schema?: z.ZodType;
}

/** What a provider returns: the reply text, its tokens, and what it cost in millionths of a US dollar. */
export interface ProviderResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

/** A model provider: Anthropic, OpenRouter, or a fake in tests. */
export interface LlmProvider {
  complete(request: ProviderRequest): Promise<ProviderResponse>;
}

/** A namespace has spent its monthly cap, so no further provider call is made. */
export class LlmCapExceededError extends Error {}

/** A provider's reply still did not match the schema after one repair. */
export class LlmOutputError extends Error {}

/** The model id names a provider that is not configured. */
export class LlmUnknownModelError extends Error {}

/** What the pipeline calls: a schema-validated result, or the reply as the model wrote it. */
export interface Llm {
  complete<S extends z.ZodType>(request: {
    namespace: string;
    model: string;
    system: string;
    messages: readonly LlmMessage[];
    schema: S;
  }): Promise<z.output<S>>;
  /** One call, no parsing: a provider that is never asked for structured output. */
  text(request: {
    namespace: string;
    model: string;
    system: string;
    messages: readonly LlmMessage[];
  }): Promise<{ text: string; costMicroUsd: number }>;
}

/** The first instant of the UTC month `at` falls in, the window a monthly cap counts from. */
function startOfMonthUtc(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/** Parses a reply against the schema, or explains what about it did not match. */
function parseOutput<S extends z.ZodType>(shape: S, text: string): { value: z.output<S> } | { issues: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { issues: ["the reply is not JSON"] };
  }
  const parsed = shape.safeParse(data);
  if (parsed.success) return { value: parsed.data };
  return {
    issues: parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
  };
}

/** The provider and model a `provider:model` id names, or `undefined` when the provider is not configured. */
function route(
  providers: Readonly<Record<string, LlmProvider>>,
  id: string,
): { provider: LlmProvider; model: string } | undefined {
  const colon = id.indexOf(":");
  if (colon < 0) return undefined;
  const name = id.slice(0, colon);
  const provider = Object.hasOwn(providers, name) ? providers[name] : undefined;
  return provider === undefined ? undefined : { provider, model: id.slice(colon + 1) };
}

/** The messages of one repair: what was asked, the bad reply, and what was wrong with it. */
function repairMessages(messages: readonly LlmMessage[], reply: string, issues: readonly string[]): LlmMessage[] {
  return [
    ...messages,
    ...(reply === "" ? [] : [{ role: "assistant" as const, content: reply }]),
    {
      role: "user",
      content: [
        "The reply did not match the schema.",
        ...issues.map((issue) => `- ${issue}`),
        "Reply with only valid JSON matching the schema, and nothing else.",
      ].join("\n"),
    },
  ];
}

/** Builds the adapter: it holds the database, the providers by name, the cap, and the clock. */
export function createLlm(options: {
  db: NodePgDatabase;
  providers: Readonly<Record<string, LlmProvider>>;
  monthlyCapMicroUsd: number;
  now: () => Date;
}): Llm {
  /** What the namespace has spent since the first instant of the UTC month containing `at`. */
  async function spentMicroUsd(namespace: string, at: Date): Promise<number> {
    return withNamespace(options.db, namespace, async (tx) => {
      const [row] = await tx
        .select({ total: sql<string | null>`sum(${schema.llmCalls.costMicroUsd})` })
        .from(schema.llmCalls)
        .where(and(eq(schema.llmCalls.namespaceId, namespace), gte(schema.llmCalls.createdAt, startOfMonthUtc(at))));
      return Number(row?.total ?? 0);
    });
  }

  /** One priced and logged provider call, refused when the cap is already spent; it asks for structured output only when the request carries a schema. */
  async function ask(
    target: { provider: LlmProvider; model: string },
    request: { namespace: string; model: string; system: string; schema?: z.ZodType },
    messages: readonly LlmMessage[],
  ): Promise<ProviderResponse> {
    const at = options.now();
    if ((await spentMicroUsd(request.namespace, at)) >= options.monthlyCapMicroUsd) {
      throw new LlmCapExceededError(`namespace ${request.namespace} has spent its monthly cap`);
    }
    const response = await target.provider.complete({
      model: target.model,
      system: request.system,
      messages,
      ...(request.schema === undefined ? {} : { schema: request.schema }),
    });
    await withNamespace(options.db, request.namespace, async (tx) => {
      await tx.insert(schema.llmCalls).values({
        namespaceId: request.namespace,
        model: request.model,
        inputTokens: response.inputTokens,
        outputTokens: response.outputTokens,
        costMicroUsd: response.costMicroUsd,
        createdAt: at,
      });
    });
    return response;
  }

  return {
    async complete<S extends z.ZodType>(request: {
      namespace: string;
      model: string;
      system: string;
      messages: readonly LlmMessage[];
      schema: S;
    }): Promise<z.output<S>> {
      const target = route(options.providers, request.model);
      if (target === undefined) throw new LlmUnknownModelError(`no provider is configured for model ${request.model}`);

      const first = await ask(target, request, request.messages);
      const valid = parseOutput(request.schema, first.text);
      if ("value" in valid) return valid.value;

      const repaired = await ask(target, request, repairMessages(request.messages, first.text, valid.issues));
      const again = parseOutput(request.schema, repaired.text);
      if ("value" in again) return again.value;
      throw new LlmOutputError("the reply did not match the schema after one repair");
    },

    async text(request: {
      namespace: string;
      model: string;
      system: string;
      messages: readonly LlmMessage[];
    }): Promise<{ text: string; costMicroUsd: number }> {
      const target = route(options.providers, request.model);
      if (target === undefined) throw new LlmUnknownModelError(`no provider is configured for model ${request.model}`);

      const response = await ask(target, request, request.messages);
      return { text: response.text, costMicroUsd: response.costMicroUsd };
    },
  };
}

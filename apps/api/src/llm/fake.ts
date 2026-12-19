// A provider for tests: it answers from a scripted list and records every request, so no test touches the network.
import type { LlmProvider, ProviderRequest, ProviderResponse } from "./llm.ts";

/** What a fake reply costs when the test does not say: nothing. */
const FREE = { inputTokens: 0, outputTokens: 0, costMicroUsd: 0 };

/** A provider that answers with `replies` in order (an `Error` rejects) and records each request it got. */
export function createFakeProvider(
  replies: readonly (string | Error)[],
  usage: { inputTokens: number; outputTokens: number; costMicroUsd: number } = FREE,
): LlmProvider & { readonly requests: ProviderRequest[] } {
  const requests: ProviderRequest[] = [];
  let next = 0;
  return {
    requests,
    complete(request: ProviderRequest): Promise<ProviderResponse> {
      requests.push(request);
      const reply = replies[next];
      next += 1;
      if (reply === undefined) return Promise.reject(new Error("the fake provider has no reply left"));
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({ text: reply, ...usage });
    },
  };
}

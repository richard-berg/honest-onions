import type { Bundle } from "@honestonions/recipe-schema";
import { analyzePrompt, buildPrompt, inferPrompt, repairMessage, type Message } from "./prompts.ts";
import type { ConversionSource } from "./source.ts";
import { jsonOf, validateDraft, type Validation } from "./validate.ts";

export interface Completion {
  readonly text: string;
  readonly costUsd: number;
}

/** The model, injected: the pipeline does no I/O of its own. */
export type Complete = (messages: readonly Message[]) => Promise<Completion>;

export interface ConvertOptions {
  readonly complete: Complete;
  /** Product ids to reuse (the registry, such as it is). */
  readonly knownProducts?: readonly string[];
  /** Repairs allowed per stage after the first reply. */
  readonly maxRepairs?: number;
}

export interface Conversion {
  /** Absent when stage 2 never passed the checks. */
  readonly bundle?: Bundle;
  /** Lint warnings on the bundle, for the reviewer. */
  readonly warnings: readonly string[];
  /** What failed, by stage, including repaired attempts. */
  readonly failures: readonly { readonly stage: "build" | "infer"; readonly problems: readonly string[] }[];
  readonly calls: number;
  readonly costUsd: number;
}

/** Converts one recipe in three stages, repairing what fails the checks; a failed stage 3 keeps stage 2's draft. */
export async function convert(source: ConversionSource, options: ConvertOptions): Promise<Conversion> {
  const maxRepairs = options.maxRepairs ?? 2;
  const failures: Conversion["failures"][number][] = [];
  let calls = 0;
  let costUsd = 0;
  const ask = async (messages: readonly Message[]): Promise<string> => {
    const reply = await options.complete(messages);
    calls += 1;
    costUsd += reply.costUsd;
    return reply.text;
  };

  const checked = async (stage: "build" | "infer", prompt: Message[]) => {
    const messages = [...prompt];
    for (let repairs = 0; ; repairs += 1) {
      const text = await ask(messages);
      const result: Validation = validateDraft(text, source);
      if (result.ok) return result;
      failures.push({ stage, problems: result.problems });
      if (repairs >= maxRepairs) return undefined;
      messages.push({ role: "assistant", content: text }, repairMessage(result.problems));
    }
  };

  const analysis = jsonOf(await ask(analyzePrompt(source, options.knownProducts ?? [])));
  const built = await checked("build", buildPrompt(source, analysis));
  if (built === undefined) return { warnings: [], failures, calls, costUsd };
  const inferred = await checked("infer", inferPrompt(source, JSON.stringify(built.bundle)));
  const { bundle, warnings } = inferred ?? built;
  return { bundle, warnings, failures, calls, costUsd };
}

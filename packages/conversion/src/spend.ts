import type { Complete } from "./pipeline.ts";

/** The operator's limits for the conversion research, in US dollars (2026-10-23, #52). */
export const WARN_USD = 50;
export const STOP_USD = 80;

export class SpendLimitError extends Error {}

/** Wraps a model so that it keeps a ledger: warns when spend crosses WARN_USD and stops at STOP_USD. */
export function meter(
  complete: Complete,
  ledger: { readonly spentUsd: number; record: (costUsd: number) => Promise<void>; warn: (totalUsd: number) => void },
): Complete {
  let total = ledger.spentUsd;
  return async (messages) => {
    if (total >= STOP_USD) {
      throw new SpendLimitError(`spent $${total.toFixed(2)}, at the $${String(STOP_USD)} hard stop`);
    }
    const reply = await complete(messages);
    const before = total;
    total += reply.costUsd;
    await ledger.record(reply.costUsd);
    if (before < WARN_USD && total >= WARN_USD) ledger.warn(total);
    return reply;
  };
}

// Offline ADR-007 experiment. Eligibility spends a simulated slot only. A real crawl still needs
// legal review and a separate operator decision.

/** One observation on the fake clock, with the robots decision for this URL's path and query. */
export interface DiscoveryCandidate {
  readonly url: string;
  readonly atMs: number;
  readonly robotsAllowed?: boolean;
}

/** An absent registry answer differs from an explicit check that the host hasn't opted out. */
export interface HostPolicy {
  readonly optedOut?: boolean;
  readonly budget?: { readonly limit: number; readonly windowMs: number };
}

/** A retry time describes a window boundary. It queues no work. */
export type DiscoveryDecision =
  | { readonly status: "skip"; readonly reason: "invalid-url" | "opt-out" | "robots-blocked" }
  | { readonly status: "postpone"; readonly reason: "unknown-opt-out" | "unknown-robots" | "unknown-budget" }
  | { readonly status: "postpone"; readonly reason: "budget-exhausted"; readonly retryAtMs: number }
  | { readonly status: "eligible"; readonly reason: "allowed-within-budget" };

function discoveryTarget(url: string): URL | null {
  // Require a literal HTTP(S) authority without userinfo, even an empty "@". URL.parse alone
  // silently repairs missing slashes, backslashes and embedded tabs or newlines.
  if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url) || /[\s\p{Cc}\\]/u.test(url)) return null;
  return URL.parse(url);
}

/**
 * In this experiment a host refusal covers case variants and a final DNS root dot.
 * Permission still requires a policy for the exact URL.hostname.
 */
export function discoveryOptOutKey(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}

/**
 * Simulate candidates in order, starting with full budgets. Return one decision per input.
 * Open policy choices for ADR-007: this experiment keys by URL.hostname across schemes and ports,
 * postpones unknowns after checking explicit refusals, and starts a fixed window on first use.
 */
export function simulateDiscovery(
  candidates: readonly DiscoveryCandidate[],
  hosts: ReadonlyMap<string, HostPolicy>,
): DiscoveryDecision[] {
  const refused = new Set<string>();
  for (const [host, policy] of hosts) {
    if (policy.optedOut) refused.add(discoveryOptOutKey(host));
  }

  const windows = new Map<string, { used: number; resetAtMs: number }>();
  let previousMs = 0;
  return candidates.map(({ url, atMs, robotsAllowed }): DiscoveryDecision => {
    if (!Number.isSafeInteger(atMs) || atMs < previousMs) {
      throw new RangeError("Expected nondecreasing, nonnegative integer milliseconds");
    }
    previousMs = atMs;

    const target = discoveryTarget(url);
    if (!target) return { status: "skip", reason: "invalid-url" };
    const host = target.hostname;
    if (refused.has(discoveryOptOutKey(host))) return { status: "skip", reason: "opt-out" };
    const policy = hosts.get(host);
    if (robotsAllowed === false) return { status: "skip", reason: "robots-blocked" };
    if (policy?.optedOut === undefined) return { status: "postpone", reason: "unknown-opt-out" };
    if (robotsAllowed === undefined) return { status: "postpone", reason: "unknown-robots" };
    if (!policy.budget) return { status: "postpone", reason: "unknown-budget" };

    const { limit, windowMs } = policy.budget;
    let window = windows.get(host);
    if (!window || atMs >= window.resetAtMs) {
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        !Number.isSafeInteger(windowMs) ||
        windowMs < 1 ||
        !Number.isSafeInteger(atMs + windowMs)
      ) {
        throw new RangeError("Expected a positive integer budget and a representable window end");
      }
      window = { used: 0, resetAtMs: atMs + windowMs };
      windows.set(host, window);
    }
    if (window.used >= limit) {
      return { status: "postpone", reason: "budget-exhausted", retryAtMs: window.resetAtMs };
    }
    window.used++;
    return { status: "eligible", reason: "allowed-within-budget" };
  });
}

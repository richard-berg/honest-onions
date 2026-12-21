// Fetches pages politely: robots.txt first, one request at a time per host with a pause between, hosts
// side by side, an honest user agent, and no more requests to a site that refuses one.
import { parseRobots, type Robots } from "./robots.ts";

const AGENT = "HonestOnions";
const USER_AGENT = `${AGENT}/0.1 (+https://honestonions.org)`;

/** The least pause between two requests to one host, and the longest a site's Crawl-delay is honored for. */
const PAUSE_SECONDS = 3;
const MAX_PAUSE_SECONDS = 30;
const MAX_REDIRECTS = 5;
const MAX_CHARS = 5 * 1_048_576;
const TIMEOUT_MS = 15_000;
/** A site that answers with one of these wants no more requests. */
const REFUSED: ReadonlySet<number> = new Set([403, 429]);
const MOVED: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** A page, or why there is none. */
export type Fetched = { readonly url: string; readonly html: string } | { readonly url: string; readonly miss: string };

/** The network and the pause, replaced in tests. */
export interface Network {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly sleep: (seconds: number) => Promise<void>;
}

interface Host {
  robots: Robots;
  queue: Promise<unknown>;
  /** The status a site refused us with; it isn't asked again. */
  refusal?: number;
}

/** A fetcher that remembers each host's rules and takes its requests to that host one at a time. */
export function politeFetcher(network: Network): (url: string) => Promise<Fetched> {
  const hosts = new Map<string, Promise<Host>>();

  const get = (url: string): Promise<Response> =>
    network.fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "user-agent": USER_AGENT },
    });

  /** A missing robots.txt allows everything; an unreadable one (a server error) allows nothing. */
  const readRobots = async (origin: string): Promise<Robots> => {
    const none = parseRobots("User-agent: *\nDisallow: /", AGENT);
    try {
      let target = new URL("/robots.txt", origin);
      for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
        const response = await get(target.href);
        const location = response.headers.get("location");
        if (MOVED.has(response.status) && location !== null) target = new URL(location, target);
        else if (response.ok) return parseRobots((await response.text()).slice(0, MAX_CHARS), AGENT);
        else return response.status < 500 ? parseRobots("", AGENT) : none;
      }
      return none;
    } catch {
      return none;
    }
  };

  const hostOf = (origin: string): Promise<Host> => {
    let host = hosts.get(origin);
    if (host === undefined) {
      host = readRobots(origin).then((robots) => ({ robots, queue: Promise.resolve() }));
      hosts.set(origin, host);
    }
    return host;
  };

  /** One request in the host's turn, after its pause. */
  const inTurn = async (target: URL): Promise<Response | "refused"> => {
    const host = await hostOf(target.origin);
    if (!host.robots.allows(`${target.pathname}${target.search}`)) return "refused";
    const pause = Math.min(Math.max(host.robots.crawlDelaySeconds ?? 0, PAUSE_SECONDS), MAX_PAUSE_SECONDS);
    const turn = host.queue.then(async () => {
      if (host.refusal !== undefined) return new Response(null, { status: host.refusal });
      await network.sleep(pause);
      const response = await get(target.href);
      if (REFUSED.has(response.status)) host.refusal = response.status;
      return response;
    });
    host.queue = turn.catch(() => undefined);
    return turn;
  };

  return async (url) => {
    try {
      let target = new URL(url);
      for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
        const response = await inTurn(target);
        if (response === "refused") return { url, miss: "robots.txt" };
        const location = response.headers.get("location");
        if (MOVED.has(response.status) && location !== null) target = new URL(location, target);
        else if (response.ok) return { url, html: (await response.text()).slice(0, MAX_CHARS) };
        else return { url, miss: `HTTP ${String(response.status)}` };
      }
      return { url, miss: "too many redirects" };
    } catch {
      return { url, miss: "network" };
    }
  };
}

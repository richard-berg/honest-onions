// Fetches one page a household asked to import, refusing every address a public web page is never served
// from: a server that connects wherever a user's URL points is how a private network leaks (SSRF). Known
// limit, not solved here: a name may resolve differently for this check and for the connection (DNS rebinding).
import { lookup as resolve } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** A page the household can't be given; its message is what they're told. */
export class PageError extends Error {}

/** Fetches one page's HTML, or throws a `PageError` saying why it can't. */
export type FetchPage = (url: string) => Promise<string>;

/** How long one fetch may take, every redirect included. */
const TIMEOUT_MS = 10_000;

/** The largest page accepted: 5 MiB. */
const MAX_PAGE_BYTES = 5 * 1_048_576;

/** How many redirects one fetch follows before it gives up. */
const MAX_REDIRECTS = 5;

/** What the fetcher calls itself, and where a publisher can read about it. */
const USER_AGENT = "HonestOnions/0.1 (+https://honestonions.org)";

/** The statuses that move a request elsewhere. */
const MOVED: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Why a page can't be read at all. */
const UNFETCHED = "the page couldn't be fetched";

/** Why a host won't be connected to. */
const NOT_PUBLIC = "the address isn't a public web page";

/** Why a page is too big to read. */
const TOO_LARGE = "the page is larger than 5 MB";

/** The ranges a public web page is never served from: loopback, private, link-local, and multicast. */
const BLOCKED: BlockList = blockedAddresses();

/** A block list of every address range the fetcher refuses. */
function blockedAddresses(): BlockList {
  const list = new BlockList();
  const v4: readonly (readonly [string, number])[] = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.168.0.0", 16],
    // 224.0.0.0 and every address above it: multicast, reserved, and broadcast.
    ["224.0.0.0", 3],
  ];
  for (const [network, prefix] of v4) list.addSubnet(network, prefix, "ipv4");
  for (const address of ["::", "::1"]) list.addAddress(address, "ipv6");
  const v6: readonly (readonly [string, number])[] = [
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8],
  ];
  for (const [network, prefix] of v6) list.addSubnet(network, prefix, "ipv6");
  return list;
}

/** The IPv6 address's eight 16-bit groups, `::` expanded; `undefined` when the text isn't an IPv6 address. */
function ipv6Groups(address: string): number[] | undefined {
  if (isIP(address) !== 6) return undefined;
  const [head = "", tail] = address.split("::");
  const groupsOf = (part: string | undefined): number[] | undefined => {
    if (part === undefined || part === "") return [];
    const groups: number[] = [];
    for (const piece of part.split(":")) {
      const quad = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(piece);
      if (quad !== null) {
        const [a = 0, b = 0, c = 0, d = 0] = quad.slice(1).map((octet) => Number(octet));
        if (a > 255 || b > 255 || c > 255 || d > 255) return undefined;
        groups.push((a << 8) | b, (c << 8) | d);
      } else if (/^[0-9a-f]{1,4}$/i.test(piece)) {
        groups.push(Number.parseInt(piece, 16));
      } else {
        return undefined;
      }
    }
    return groups;
  };
  const first = groupsOf(head);
  const last = groupsOf(tail);
  if (first === undefined || last === undefined) return undefined;
  if (tail === undefined) return first.length === 8 ? first : undefined;
  const fill = 8 - first.length - last.length;
  if (fill < 1) return undefined;
  return [...first, ...Array.from({ length: fill }, () => 0), ...last];
}

/** The IPv4 address an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, in any form) names, else `undefined`. */
function mappedIpv4Of(address: string): string | undefined {
  const groups = ipv6Groups(address);
  if (groups === undefined) return undefined;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  const head = groups.slice(0, 5);
  if (groups[5] !== 0xffff || head.some((group) => group !== 0)) return undefined;
  return `${String(high >> 8)}.${String(high & 0xff)}.${String(low >> 8)}.${String(low & 0xff)}`;
}

/** Whether an address a host resolved to is public: anything else is refused before a request is made. */
function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  const mapped = mappedIpv4Of(address);
  if (mapped !== undefined) return !BLOCKED.check(mapped, "ipv4");
  return !BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** A URL's hostname without the brackets an IPv6 literal is written in. */
function hostOf(url: URL): string {
  return url.hostname.replaceAll(/^\[|\]$/g, "");
}

/** Whether this is a page URL the fetcher may request: http or https, with no user or password. */
function isPageUrl(url: URL): boolean {
  return (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "";
}

/** Every address a host resolves to, as `node:dns` reports them. */
function resolveHost(host: string): Promise<string[]> {
  return resolve(host, { all: true }).then((addresses) => addresses.map(({ address }) => address));
}

/** The page's text, refusing one larger than the limit as it streams in. */
async function textOf(response: Response): Promise<string> {
  const stream: ReadableStream<Uint8Array> | null = response.body;
  if (stream === null) return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_PAGE_BYTES) {
      await reader.cancel();
      throw new PageError(TOO_LARGE);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * A fetcher for a household's URL: one public page, redirects followed by hand so each address is checked
 * before the request that would reach it. `deps` replaces the network and the resolver in tests.
 */
export function createPageFetcher(
  deps: {
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    lookup?: (host: string) => Promise<string[]>;
  } = {},
): FetchPage {
  const get: (url: string, init?: RequestInit) => Promise<Response> = deps.fetch ?? ((url, init) => fetch(url, init));
  const lookup = deps.lookup ?? resolveHost;

  return async (url) => {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      let target = new URL(url);
      for (let redirects = 0; ; redirects += 1) {
        if (!isPageUrl(target)) throw new PageError(UNFETCHED);
        const addresses = await lookup(hostOf(target));
        if (addresses.some((address) => !isPublicAddress(address))) throw new PageError(NOT_PUBLIC);
        const response = await get(target.href, {
          redirect: "manual",
          signal,
          headers: { "user-agent": USER_AGENT },
        });
        const location = response.headers.get("location");
        if (MOVED.has(response.status) && location !== null) {
          if (redirects >= MAX_REDIRECTS) throw new PageError(UNFETCHED);
          target = new URL(location, target);
        } else if (response.ok) {
          return await textOf(response);
        } else {
          throw new PageError(UNFETCHED);
        }
      }
    } catch (error) {
      if (error instanceof PageError) throw error;
      throw new PageError(UNFETCHED);
    }
  };
}

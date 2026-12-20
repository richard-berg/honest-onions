// One public web page, fetched for a URL import (ADR-013 #8: on request, never a crawl). Every request, the
// first and each redirect's, is refused unless the host resolves to public addresses only; the job that asks
// for a page is in imports.ts.
import { lookup as lookupAll } from "node:dns/promises";
import { BlockList, isIP, isIPv4, isIPv6 } from "node:net";

/** A page the fetcher won't hand on. Its message is what the household is told. */
export class PageError extends Error {}

/** Reads one page's HTML; it rejects only with `PageError`. */
export type FetchPage = (url: string) => Promise<string>;

/** What every request says it is, so a site's owner can find the app. */
const USER_AGENT = "HonestOnions/0.1 (+https://honestonions.org)";

/** One budget for the whole fetch, redirects included. */
const TIMEOUT_MS = 10_000;

/** The page's bytes past this are refused, and its body is not read further. */
const MAX_PAGE_BYTES = 5 * 1_048_576;

/** How many redirects a fetch follows before it gives up. */
const MAX_REDIRECTS = 5;

const FETCH_FAILED = "the page couldn't be fetched";
const NOT_PUBLIC = "the address isn't a public web page";
const TOO_BIG = "the page is larger than 5 MB";

/** Every IPv4 range no page may live on: this network, private, carrier NAT, loopback, link-local, and multicast upward. */
const NOT_PUBLIC_V4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  NOT_PUBLIC_V4.addSubnet(network, prefix, "ipv4");
}
NOT_PUBLIC_V4.addRange("224.0.0.0", "255.255.255.255", "ipv4");

/** Every IPv6 range no page may live on: unspecified, loopback, unique-local, link-local, and multicast. */
const NOT_PUBLIC_V6 = new BlockList();
NOT_PUBLIC_V6.addAddress("::", "ipv6");
NOT_PUBLIC_V6.addAddress("::1", "ipv6");
NOT_PUBLIC_V6.addSubnet("fc00::", 7, "ipv6");
NOT_PUBLIC_V6.addSubnet("fe80::", 10, "ipv6");
NOT_PUBLIC_V6.addSubnet("ff00::", 8, "ipv6");

/** A host's addresses. The default asks node:dns for every one of them. */
type Lookup = (host: string) => Promise<string[]>;

/** An IPv6 literal's two hex groups for a trailing dotted IPv4, so one parser reads every spelling. */
function hexTailOf(address: string): string {
  const match = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  const octets = match?.[2]?.split(".").map((part) => Number(part));
  if (match === null || octets === undefined || octets.length !== 4 || octets.some((octet) => octet > 255))
    return address;
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return `${match[1] ?? ""}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

/** One side of an IPv6 address's `::`, as its 16-bit groups, or `undefined` when it isn't hex groups. */
function groupsOf(piece: string): number[] | undefined {
  if (piece === "") return [];
  const groups: number[] = [];
  for (const group of piece.split(":")) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return undefined;
    groups.push(Number.parseInt(group, 16));
  }
  return groups;
}

/** An IPv6 address's eight 16-bit groups, or `undefined` when it isn't one. */
function ipv6Groups(address: string): number[] | undefined {
  const halves = hexTailOf(address).split("::");
  if (halves.length > 2) return undefined;
  const left = groupsOf(halves[0] ?? "");
  if (left === undefined) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const right = groupsOf(halves[1] ?? "");
  if (right === undefined) return undefined;
  const gap = 8 - left.length - right.length;
  if (gap < 1) return undefined;
  return [...left, ...Array.from({ length: gap }, () => 0), ...right];
}

/** The dotted IPv4 address an IPv4-mapped IPv6 address (`::ffff:…`) names, else `undefined`. */
function ipv4MappedOf(address: string): string | undefined {
  const groups = ipv6Groups(address);
  if (groups === undefined) return undefined;
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = groups;
  if (a !== 0 || b !== 0 || c !== 0 || d !== 0 || e !== 0 || f !== 0xffff) return undefined;
  return [g >> 8, g & 0xff, h >> 8, h & 0xff].join(".");
}

/** Whether an address a host resolved to is one page may be served from. */
function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !NOT_PUBLIC_V4.check(address, "ipv4");
  if (!isIPv6(address)) return false;
  const mapped = ipv4MappedOf(address);
  return mapped === undefined ? !NOT_PUBLIC_V6.check(address, "ipv6") : !NOT_PUBLIC_V4.check(mapped, "ipv4");
}

/** The URL a page may be fetched from: `http` or `https`, with no user or password; else `undefined`. */
export function pageUrl(text: string, base?: URL): URL | undefined {
  let url: URL;
  try {
    url = base === undefined ? new URL(text) : new URL(text, base);
  } catch {
    return undefined;
  }
  const plain = (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "";
  return plain ? url : undefined;
}

/** Every address a host resolves to; a literal address is its own answer. */
async function resolveAddresses(host: string): Promise<string[]> {
  if (isIP(host) !== 0) return [host];
  return (await lookupAll(host, { all: true })).map(({ address }) => address);
}

/** Refuses a URL whose host resolves to any address that isn't a public web page's. */
async function refuseNonPublic(url: URL, lookup: Lookup): Promise<void> {
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new PageError(FETCH_FAILED);
  }
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) throw new PageError(NOT_PUBLIC);
}

/** A response's body as text, refusing it once it is past the page limit. */
async function pageText(response: Response): Promise<string> {
  const body: ReadableStream<Uint8Array> | null = response.body;
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const read = await reader.read();
    if (read.done) break;
    total += read.value.byteLength;
    if (total > MAX_PAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new PageError(TOO_BIG);
    }
    chunks.push(read.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Builds the fetcher a URL import uses. `deps` exists for tests: a fake `fetch` and `lookup` answer every
 * request without a network, and production omits both.
 */
export function createPageFetcher(
  deps: {
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    lookup?: (host: string) => Promise<string[]>;
  } = {},
): FetchPage {
  const request = deps.fetch ?? globalThis.fetch;
  const lookup = deps.lookup ?? resolveAddresses;
  return async (url) => {
    const start = pageUrl(url);
    if (start === undefined) throw new PageError(FETCH_FAILED);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let current = start;
    for (let followed = 0; ; followed += 1) {
      await refuseNonPublic(current, lookup);
      let response: Response;
      try {
        response = await request(current.href, {
          redirect: "manual",
          signal,
          headers: { "user-agent": USER_AGENT },
        });
      } catch {
        throw new PageError(FETCH_FAILED);
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null || followed >= MAX_REDIRECTS) throw new PageError(FETCH_FAILED);
        const next = pageUrl(location, current);
        if (next === undefined) throw new PageError(FETCH_FAILED);
        current = next;
        continue;
      }
      if (!response.ok) throw new PageError(FETCH_FAILED);
      try {
        return await pageText(response);
      } catch (error) {
        throw error instanceof PageError ? error : new PageError(FETCH_FAILED);
      }
    }
  };
}

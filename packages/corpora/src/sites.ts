// Which public pages the web corpus reads: the library's own source pages, most-used sites first.

/** One site and the distinct pages the library took from it. */
export interface Site {
  readonly site: string;
  readonly urls: readonly string[];
}

/** The page's site (its host without "www."), or undefined when the text isn't a web address. */
function siteOf(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  return protocol === "http:" || protocol === "https:" ? hostname.replace(/^www\./, "") : undefined;
}

/** The sites by how many distinct pages the library took from each, most first, ties by name. */
export function rankSites(urls: readonly string[]): Site[] {
  const sites = new Map<string, Set<string>>();
  for (const url of urls) {
    const site = siteOf(url);
    if (site === undefined) continue;
    sites.set(site, (sites.get(site) ?? new Set()).add(url));
  }
  return [...sites]
    .map(([site, pages]) => ({ site, urls: [...pages].sort() }))
    .sort((a, b) => b.urls.length - a.urls.length || (a.site < b.site ? -1 : 1));
}

/** Up to `limit` pages in rank order, at most `perSite` from one site, so that no site is the whole corpus. */
export function pickPages(sites: readonly Site[], limit: number, perSite: number): string[] {
  return sites.flatMap((site) => site.urls.slice(0, perSite)).slice(0, limit);
}

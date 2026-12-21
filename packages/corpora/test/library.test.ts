import { gzipSync, strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { paprikaCorpus, webCorpus } from "../src/library.ts";
import { politeFetcher, type Network } from "../src/polite.ts";
import { parseRobots } from "../src/robots.ts";
import { pickPages, rankSites } from "../src/sites.ts";

// Every recipe, site, and robots.txt here is invented.
const entry = (recipe: object): Uint8Array => gzipSync(strToU8(JSON.stringify(recipe)));

describe("the Paprika loader", () => {
  const archive = zipSync({
    "Toast.paprikarecipe": entry({
      name: "Toast",
      ingredients: "1 slice bread\n\n1 tsp butter",
      directions: "Toast the bread.\nButter it.",
      source_url: "https://www.example.com/toast",
    }),
    "Empty.paprikarecipe": entry({ name: "Empty", ingredients: "", directions: "" }),
  });

  it("keeps each line and step, the source page, and counts what it can't read", () => {
    const { recipes, skipped } = paprikaCorpus(archive, "2000-01-01");
    expect(skipped).toBe(1);
    expect(recipes).toEqual([
      {
        corpus: "paprika",
        id: "toast",
        title: "Toast",
        url: "https://www.example.com/toast",
        ingredients: ["1 slice bread", "1 tsp butter"],
        steps: [
          { number: 1, text: "Toast the bread." },
          { number: 2, text: "Butter it." },
        ],
        entities: [],
        edges: [],
      },
    ]);
  });
});

describe("the web corpus", () => {
  const page = (name: string): string =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "Recipe",
      name,
      recipeIngredient: ["1 egg"],
      recipeInstructions: "Boil it.",
    })}</script>`;

  it("reads each page's JSON-LD recipe, with distinct ids, and counts pages without one", () => {
    const { recipes, skipped } = webCorpus(
      [
        { url: "https://example.com/a", html: page("Egg") },
        { url: "https://example.com/b", html: page("Egg") },
        { url: "https://example.com/c", html: "<p>no recipe</p>" },
      ],
      "2000-01-01",
    );
    expect(skipped).toBe(1);
    expect(recipes.map((recipe) => [recipe.corpus, recipe.id, recipe.url])).toEqual([
      ["web", "egg", "https://example.com/a"],
      ["web", "egg-2", "https://example.com/b"],
    ]);
  });
});

describe("site ranking", () => {
  const sites = rankSites([
    "https://www.b.example/1",
    "https://b.example/2",
    "https://a.example/1",
    "https://a.example/1",
    "https://c.example/1",
    "not a url",
    "",
  ]);

  it("counts distinct pages per site, most first, ties by name", () => {
    expect(sites.map((site) => [site.site, site.urls.length])).toEqual([
      ["b.example", 2],
      ["a.example", 1],
      ["c.example", 1],
    ]);
  });

  it("caps each site and the total", () => {
    expect(pickPages(sites, 2, 1)).toEqual(["https://b.example/2", "https://a.example/1"]);
  });
});

describe("robots.txt", () => {
  const text = [
    "User-agent: *",
    "Disallow: /",
    "",
    "User-agent: other",
    "User-agent: HonestOnions",
    "Crawl-delay: 7",
    "Disallow: /private",
    "Allow: /private/open",
    "Disallow: /*.pdf$",
  ].join("\n");

  it("takes the group that names the crawler, longest match first", () => {
    const robots = parseRobots(text, "HonestOnions");
    expect(["/a", "/private/x", "/private/open/x", "/x/y.pdf", "/x/y.pdf?q"].map(robots.allows)).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
    expect(robots.crawlDelaySeconds).toBe(7);
  });

  it("falls back to the * group, and allows everything with no rules", () => {
    expect(parseRobots(text, "someone").allows("/a")).toBe(false);
    expect(parseRobots("", "someone").allows("/a")).toBe(true);
  });
});

describe("the polite fetcher", () => {
  const network = (pages: Record<string, Response>): Network & { seen: string[]; pauses: number[] } => {
    const seen: string[] = [];
    const pauses: number[] = [];
    return {
      seen,
      pauses,
      fetch: (url) => {
        seen.push(url);
        return Promise.resolve(pages[url]?.clone() ?? new Response("", { status: 404 }));
      },
      sleep: (seconds) => {
        pauses.push(seconds);
        return Promise.resolve();
      },
    };
  };

  it("reads robots.txt once, pauses before each page, and follows a redirect", async () => {
    const net = network({
      "https://a.example/robots.txt": new Response("User-agent: *\nDisallow: /no"),
      "https://a.example/old": new Response("", { status: 301, headers: { location: "/new" } }),
      "https://a.example/new": new Response("page"),
    });
    const get = politeFetcher(net);
    expect(await get("https://a.example/old")).toEqual({ url: "https://a.example/old", html: "page" });
    expect(await get("https://a.example/no")).toEqual({ url: "https://a.example/no", miss: "robots.txt" });
    expect(await get("https://a.example/gone")).toEqual({ url: "https://a.example/gone", miss: "HTTP 404" });
    expect(net.seen.filter((url) => url.endsWith("robots.txt"))).toHaveLength(1);
    expect(net.seen).not.toContain("https://a.example/no");
    expect(net.pauses).toEqual([3, 3, 3]);
  });

  it("stops asking a site that refuses a page", async () => {
    const net = network({ "https://a.example/1": new Response("", { status: 403 }) });
    const get = politeFetcher(net);
    const answers = await Promise.all(["https://a.example/1", "https://a.example/2"].map(get));
    expect(answers.map((answer) => ("miss" in answer ? answer.miss : "page"))).toEqual(["HTTP 403", "HTTP 403"]);
    expect(net.seen).not.toContain("https://a.example/2");
  });

  it("fetches nothing from a site whose robots.txt fails", async () => {
    const net = network({ "https://a.example/robots.txt": new Response("", { status: 503 }) });
    expect(await politeFetcher(net)("https://a.example/x")).toEqual({ url: "https://a.example/x", miss: "robots.txt" });
  });
});

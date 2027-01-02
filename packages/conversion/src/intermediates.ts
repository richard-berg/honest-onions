// The Zipf test: which named intermediates (base food × state) recipes use. A draft graph says
// which results one step hands to another, but seldom what to call them, so a standardize pass names them.
import {
  parseStrictJson,
  ReferenceSlug,
  TechniqueId,
  type Implementation,
  type Product,
} from "@honestonions/recipe-schema";
import * as z from "zod";
import { lexicon } from "./references.ts";
import { PROMPT_VERSION, type Message } from "./prompts.ts";
import { jsonOf } from "./validate.ts";

const SERVE = TechniqueId.parse("t-zu44s7j5uxg");

/** States a name may use, so one intermediate gets one spelling. "none" is a mixture that is itself the food. */
export const STATES = [
  ..."none chopped diced sliced minced grated crushed ground shredded julienned zested juiced peeled trimmed".split(
    " ",
  ),
  ..."melted softened beaten whisked whipped creamed mixed kneaded proved rolled shaped coated marinated".split(" "),
  ..."sauteed fried browned seared grilled roasted baked toasted boiled blanched steamed simmered poached".split(" "),
  ..."reduced drained rinsed soaked mashed pureed strained seasoned cooked chilled frozen cooled preheated".split(" "),
];

/** A node whose result a later step takes, as the naming prompt shows it. */
export interface Candidate {
  readonly node: string;
  /** What the node is, in one line: an ingredient with its prep, or a step's technique, inputs, and text. */
  readonly description: string;
}

/**
 * The results one step hands to another: each op that a later op takes from, and each prepped ingredient.
 * Raw ingredients aren't intermediates, and what only a "serve" step takes is the finished dish.
 */
export function candidates(impl: Implementation, products: readonly Product[] = []): Candidate[] {
  const slugs = new Map(products.map((p) => [p.id, p.slug]));
  const taken = new Set<string>();
  for (const node of impl.nodes) {
    if (node.kind !== "op" || node.technique === SERVE) continue;
    for (const item of node.in ?? []) {
      const from = typeof item === "string" ? item : "from" in item ? item.from : undefined;
      if (from !== undefined) taken.add(from.split(".")[0] ?? from);
    }
  }
  return impl.nodes.flatMap((node) => {
    if (node.kind === "input") {
      if (node.prep === undefined) return [];
      return [
        { node: node.id, description: `ingredient ${slugs.get(node.product) ?? node.id}, prepared: ${node.prep}` },
      ];
    }
    if (node.kind !== "op" || !taken.has(node.id)) return [];
    const inputs = (node.in ?? []).flatMap((item) =>
      typeof item === "string" ? [item] : "from" in item ? [item.from] : [],
    );
    return [
      {
        node: node.id,
        description: `step "${lexicon.techniques.get(node.technique)?.slug ?? node.id}" of [${inputs.join(", ")}]: ${node.text}`,
      },
    ];
  });
}

/** Asks for each candidate's canonical name; `bases` are Product slugs to reuse. */
export function namePrompt(
  title: string,
  impl: Implementation,
  bases: readonly string[],
  products: readonly Product[] = [],
): Message[] {
  const slugs = new Map(products.map((p) => [p.id, p.slug]));
  const ingredients = impl.nodes.flatMap((node) =>
    node.kind === "input" ? [`${node.id} = ${slugs.get(node.product) ?? node.id}`] : [],
  );
  const lines = candidates(impl, products).map((candidate) => `${candidate.node}: ${candidate.description}`);
  return [
    {
      role: "system",
      content: "You name the intermediate foods in recipes consistently. Reply with one JSON object and nothing else.",
    },
    {
      role: "user",
      content: `Name the result of each listed node of the recipe "${title}" as a reusable food that other recipes could
also use. Reply {"names": [{"node": "<node id>", "base": "<food slug>", "state": "<state>"}]}.

"base" is a generic lowercase slug with "-" between words: the food itself ("onion-yellow", "egg-white", "cream-heavy"),
or for a mixture the common culinary name of what it is ("batter-cake", "sauce-white", "dough-bread", "filling-apple").
Never put the dish's title, a brand, or a quantity in it. "state" is what was done to it, one of: ${STATES.join(", ")}.
Use "none" for a mixture that is its own food, such as a batter or a sauce. A step that only moves food (removing
it from the oven, transferring it) keeps the name of what it took.
Reuse these slugs where they fit: ${bases.join(", ")}.

Ingredients:
${ingredients.join("\n")}

Nodes to name:
${lines.join("\n")}`,
    },
  ];
}

const reply = z.object({
  names: z.array(z.object({ node: z.string(), base: z.string(), state: z.string() })),
});

/** The names in a reply, as "base" or "base, state"; raw ingredients, unknown nodes, states, and malformed ids are dropped. */
export function parseNames(text: string, impl: Implementation): Map<string, string> {
  const wanted = new Set(candidates(impl).map((candidate) => candidate.node));
  const states = new Set(STATES);
  const inputs = new Set(impl.nodes.flatMap((node) => (node.kind === "input" ? [node.id] : [])));
  const names = new Map<string, string>();
  for (const { node, base, state } of reply.parse(parseStrictJson(jsonOf(text))).names) {
    if (
      !wanted.has(node) ||
      !ReferenceSlug.safeParse(base).success ||
      !states.has(state) ||
      !/^[a-z0-9]+([-_][a-z0-9]+)*$/.test(base)
    )
      continue;
    // An ingredient whose prep doesn't change it ("divided") is still raw.
    if (state === "none" && inputs.has(node)) continue;
    names.set(node, state === "none" ? base : `${base}, ${state}`);
  }
  return names;
}

/** One ranked candidate Product. `uses` counts the recipes that have it: once each, however many steps touch it. */
export interface Ranked {
  readonly name: string;
  readonly uses: number;
}

/** Ranks names across recipes by the number of recipes using each, then by name. */
export function rank(recipes: readonly Iterable<string>[]): Ranked[] {
  const counts = new Map<string, number>();
  for (const names of recipes) {
    for (const name of new Set(names)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, uses]) => ({ name, uses }))
    .sort((a, b) => b.uses - a.uses || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** How many of the top-ranked names cover `share` (0 to 1) of all uses. */
export function namesToCover(ranked: readonly Ranked[], share: number): number {
  const total = ranked.reduce((sum, r) => sum + r.uses, 0);
  let covered = 0;
  for (const [i, r] of ranked.entries()) {
    covered += r.uses;
    if (covered >= share * total) return i + 1;
  }
  return ranked.length;
}

/** A plain Zipf fit: uses ≈ c · rank^-s, by least squares on the logs. */
export interface ZipfFit {
  readonly s: number;
  readonly c: number;
  /** How much of the log-uses' variance the line explains. */
  readonly r2: number;
}

/** Fits the ranked counts that occur at least `minUses` times (the tail of singletons is all ties). */
export function fitZipf(ranked: readonly Ranked[], minUses = 2): ZipfFit {
  const points = ranked.flatMap((r, i) => (r.uses >= minUses ? [[Math.log(i + 1), Math.log(r.uses)] as const] : []));
  const n = points.length;
  if (n < 2) return { s: 0, c: 0, r2: 0 };
  const meanX = points.reduce((sum, [x]) => sum + x, 0) / n;
  const meanY = points.reduce((sum, [, y]) => sum + y, 0) / n;
  const sxx = points.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
  const sxy = points.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0);
  const syy = points.reduce((sum, [, y]) => sum + (y - meanY) ** 2, 0);
  const slope = sxy / sxx;
  return {
    s: -slope,
    c: Math.exp(meanY - slope * meanX),
    r2: syy === 0 ? 1 : (slope * sxy) / syy,
  };
}

/** Names that occur once, as a share of all names: a long tail says no small registry covers them. */
export function singletonShare(ranked: readonly Ranked[]): number {
  return ranked.length === 0 ? 0 : ranked.filter((r) => r.uses === 1).length / ranked.length;
}

/** A name without its state: "butter, melted" is "butter". */
export function baseOf(name: string): string {
  return name.split(", ")[0] ?? name;
}

/**
 * The share of every second recipe's uses that the other recipes already name: how much of an unseen recipe a
 * registry built from a corpus this size would know. Counts each name once per recipe, like `rank`.
 */
export function heldOutShare(recipes: readonly Iterable<string>[]): number {
  const known = new Set(recipes.filter((_, i) => i % 2 === 0).flatMap((names) => [...names]));
  const unseen = recipes.filter((_, i) => i % 2 === 1).flatMap((names) => [...new Set(names)]);
  return unseen.length === 0 ? 0 : unseen.filter((name) => known.has(name)).length / unseen.length;
}

/** The ranked list as CSV: rank, base, state, recipes, and the cumulative share of uses. Names only. */
export function rankedCsv(ranked: readonly Ranked[], minUses = 2): string {
  const total = ranked.reduce((sum, r) => sum + r.uses, 0);
  let covered = 0;
  const rows = ranked.flatMap((r, i) => {
    covered += r.uses;
    if (r.uses < minUses) return [];
    const [base = r.name, state = ""] = r.name.split(", ");
    return [[i + 1, base, state, r.uses, (covered / total).toFixed(4)].join(",")];
  });
  return `${["rank,base,state,recipes,cumulative_share", ...rows].join("\n")}\n`;
}

/** The coverage curve (share of uses covered by the top N names) as a small self-contained SVG. */
export function coverageSvg(ranked: readonly Ranked[]): string {
  const total = ranked.reduce((sum, r) => sum + r.uses, 0);
  const [width, height, left, bottom] = [640, 400, 56, 44];
  const x = (n: number): number => left + (n / Math.max(1, ranked.length)) * (width - left - 16);
  const y = (share: number): number => height - bottom - share * (height - bottom - 16);
  let covered = 0;
  const points = ranked.map((r, i) => {
    covered += r.uses;
    return `${x(i + 1).toFixed(1)},${y(covered / total).toFixed(1)}`;
  });
  const marks = [0.5, 0.8, 0.95].map((share) => {
    const n = namesToCover(ranked, share);
    return (
      `<line x1="${String(left)}" y1="${y(share).toFixed(1)}" x2="${x(n).toFixed(1)}" y2="${y(share).toFixed(1)}" stroke="#999" stroke-dasharray="4"/>` +
      `<text x="${(x(n) + 6).toFixed(1)}" y="${(y(share) + 14).toFixed(1)}">${String(share * 100)}%: ${String(n)}</text>`
    );
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}" font-family="sans-serif" font-size="12">`,
    `<rect width="${String(width)}" height="${String(height)}" fill="#fff"/>`,
    `<path d="M${String(left)},16V${String(height - bottom)}H${String(width - 16)}" fill="none" stroke="#333"/>`,
    `<polyline points="${[`${String(left)},${String(height - bottom)}`, ...points].join(" ")}" fill="none" stroke="#2563eb" stroke-width="2"/>`,
    ...marks,
    `<text x="${String(width / 2)}" y="${String(height - 10)}" text-anchor="middle">Products, most used first (of ${String(ranked.length)})</text>`,
    `<text x="14" y="${String(height / 2)}" transform="rotate(-90 14 ${String(height / 2)})" text-anchor="middle">Share of intermediate uses covered</text>`,
    "</svg>",
    "",
  ].join("\n");
}

/** Where one model's cached conversions from one prompt version are, under the data directory. */
export function conversionsDirectory(data: string, model: string, prompt: string = PROMPT_VERSION): string {
  return `${data}conversions/${model}/prompt-${prompt}`;
}

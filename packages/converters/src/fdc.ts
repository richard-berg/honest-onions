// USDA FoodData Central portions → proposed Product conversion facts (technical-design ADR-011).
// FDC data is public domain (CC0). This only proposes: a person picks what goes into a Product.
import { formatQuantity, parseLooseNumber, type Rational } from "@honestonions/recipe-schema";

/** One household measure of a food and its weight. */
export interface FdcPortion {
  readonly id: number;
  readonly amount: number;
  readonly modifier: string;
  readonly gramWeight: number;
}

/** The parts of an FDC food record the mapper reads. */
export interface FdcFood {
  readonly fdcId: number;
  readonly description: string;
  readonly portions: readonly FdcPortion[];
}

/** A conversion fact with its evidence. */
export interface ProposedFact {
  readonly qty: string;
  readonly equals: string;
  readonly provenance: { readonly spans: string[]; readonly note: string };
}

/** A portion read as a fact. `descriptor` says how the food was measured ("chopped"), "" when plain. */
export interface PortionFact {
  readonly kind: "volume" | "count";
  readonly descriptor: string;
  readonly fact: ProposedFact;
}

/** Choices a Product mapping makes for its food. */
export interface FdcHints {
  /** The thing a size counts ("onion" gives `{medium-onion}`). Without it, sizes are skipped. */
  readonly noun?: string;
  /** The volume descriptor to use when the food has no plain volume portion ("chopped"). */
  readonly density?: string;
}

const VOLUME_UNITS: readonly (readonly [RegExp, string])[] = [
  [/^cups?\b/, "[cup_us]"],
  [/^(?:tbsp|tablespoons?)\b/, "[tbs_us]"],
  [/^(?:tsp|teaspoons?)\b/, "[tsp_us]"],
  [/^fl\.? oz\b/, "[foz_us]"],
];

const COUNTED: Readonly<Record<string, string>> = {
  clove: "clove",
  cloves: "clove",
  stick: "stick",
  pat: "pat",
  stalk: "stalk",
  stalks: "stalk",
  sprig: "sprig",
  sprigs: "sprig",
  leaf: "leaf",
  leaves: "leaf",
  envelope: "envelope",
  cracker: "cracker",
};

const SIZE = /^(extra large|small|medium|large|jumbo)\b/;

/** A JSON number as an exact rational (FDC writes short decimals). */
const exact = (n: number): Rational => parseLooseNumber(String(n));

const quantity = (n: number, unit: string) => formatQuantity({ terms: [{ approx: false, lo: exact(n), unit }] });

/** What a portion's modifier measures, or undefined when it names nothing a Product can use. */
function measureOf(modifier: string, hints: FdcHints): Omit<PortionFact, "fact"> & { readonly unit: string } {
  const text = modifier.toLowerCase().trim();
  for (const [pattern, unit] of VOLUME_UNITS) {
    const m = pattern.exec(text);
    if (!m) continue;
    const rest = text.slice(m[0].length).replace(/^[\s,]+/, "");
    // "fluid (yields 2 cups whipped)" and a parenthesis ("(4.86 large eggs)") don't change how it was measured.
    const descriptor = rest
      .replace(/\(.*$/, "")
      .replace(/^fluid\b/, "")
      .trim();
    return { kind: "volume", unit, descriptor };
  }
  const size = SIZE.exec(text)?.[1];
  if (size && hints.noun) return { kind: "count", unit: `{${size.replace(" ", "-")}-${hints.noun}}`, descriptor: "" };
  const counted = COUNTED[/^[a-z]+/.exec(text)?.[0] ?? ""];
  if (counted) return { kind: "count", unit: `{${counted}}`, descriptor: "" };
  return { kind: "count", unit: "", descriptor: "" };
}

/** Every usable portion of a food as a fact, in FDC's order; the rest are named in `skipped`. */
export function fdcPortionFacts(food: FdcFood, hints: FdcHints = {}): { facts: PortionFact[]; skipped: string[] } {
  const facts: PortionFact[] = [];
  const skipped: string[] = [];
  for (const p of food.portions) {
    const { kind, unit, descriptor } = measureOf(p.modifier, hints);
    const said = `${String(p.amount)} ${p.modifier} = ${String(p.gramWeight)} g`;
    if (!unit || !(p.amount > 0) || !(p.gramWeight > 0)) {
      skipped.push(said);
      continue;
    }
    facts.push({
      kind,
      descriptor,
      fact: {
        qty: quantity(p.amount, unit),
        equals: quantity(p.gramWeight, "g"),
        provenance: {
          spans: [`fdc ${String(food.fdcId)} portion ${String(p.id)}`],
          note: `USDA FDC ${String(food.fdcId)} (SR Legacy), ${food.description}: ${said}`,
        },
      },
    });
  }
  return { facts, skipped };
}

// The largest measure carries the least rounding, so it states the density.
const DENSITY_ORDER = ["[cup_us]", "[foz_us]", "[tbs_us]", "[tsp_us]"];

const unitRank = (f: PortionFact) => DENSITY_ORDER.findIndex((u) => f.fact.qty.endsWith(u));

/**
 * The facts to propose: at most one density (plain, else the hinted descriptor) and the first fact
 * of each counted unit. `alternatives` holds the volume portions measured some other way.
 */
export function fdcPropose(food: FdcFood, hints: FdcHints = {}) {
  const { facts, skipped } = fdcPortionFacts(food, hints);
  const volumes = facts.filter((f) => f.kind === "volume");
  const wanted = volumes.some((f) => f.descriptor === "") ? "" : hints.density;
  const density = volumes.filter((f) => f.descriptor === wanted).sort((a, b) => unitRank(a) - unitRank(b))[0];
  const counts = new Map<string, PortionFact>();
  for (const f of facts) {
    const unit = f.fact.qty.slice(f.fact.qty.indexOf(" ") + 1);
    if (f.kind === "count" && !counts.has(unit)) counts.set(unit, f);
  }
  return {
    facts: [...(density ? [density] : []), ...counts.values()].map((f) => f.fact),
    alternatives: volumes.filter((f) => f.descriptor !== (density?.descriptor ?? wanted)),
    skipped,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function readPortion(v: unknown): FdcPortion | undefined {
  if (!isRecord(v)) return undefined;
  const { id, amount, modifier, gramWeight } = v;
  if (typeof id !== "number" || typeof amount !== "number" || typeof gramWeight !== "number") return undefined;
  return typeof modifier === "string" ? { id, amount, modifier, gramWeight } : undefined;
}

/** The foods of an FDC "SR Legacy" JSON download. Records and portions of another shape are dropped. */
export function readSrLegacy(json: unknown): FdcFood[] {
  const list = isRecord(json) ? json["SRLegacyFoods"] : undefined;
  if (!Array.isArray(list)) throw new TypeError("not an SR Legacy download: no SRLegacyFoods array");
  return list.flatMap((v: unknown) => {
    if (!isRecord(v)) return [];
    const { fdcId, description, foodPortions } = v;
    if (typeof fdcId !== "number" || typeof description !== "string") return [];
    const portions = Array.isArray(foodPortions) ? foodPortions.flatMap((p: unknown) => readPortion(p) ?? []) : [];
    return [{ fdcId, description, portions }];
  });
}

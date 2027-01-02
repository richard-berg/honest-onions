import {
  type MeasureKey,
  type Quantity,
  type Rational,
  type Term,
  ZERO,
  add,
  ceil,
  cmp,
  compareQuantities,
  convertQuantity,
  displayQuantity,
  displayRational,
  displayScale,
  div,
  formatRational,
  isKitchen,
  isNamedUnit,
  measureKey,
  mul,
  parseQuantity,
  pluralizeNamed,
  rat,
  roundKitchen,
  quantityRatio,
  scaleQuantity,
  sub,
  termToBase,
  unitDef,
} from "@honestonions/recipe-schema";
import { type ExpandOptions, type Expansion, type XNode, demandParam, expand } from "../core/expand.ts";
import { refOf } from "../core/graph.ts";
import { shownQuantity } from "../core/amounts.ts";
import {
  type CapacityRequirement,
  type CookBatchBindings,
  planCapacityBatches,
  planCookBatches,
} from "../core/capacity.ts";
import { type Library, buildLibrary, conversionsOf } from "../core/library.ts";
import { compareCodeUnits } from "../core/order.ts";

import { estimateNutrition, type AddIngredient, type NutritionEstimate, type NutritionFacts } from "./nutrition.ts";
export { nutritionKey } from "./nutrition.ts";
/**
 * Nutrient facts, estimates and gaps for resolved ingredients.
 * @experimental
 */
export type { NutritionEstimate, NutritionFacts, NutrientAmount, NutrientTotals, NutritionGap } from "./nutrition.ts";

/**
 * Estimate nutrients using the same ingredient traversal as the shopping list.
 * Include gaps for requested nutrient ids even when none of the selected foods reports them.
 * @experimental
 */
export function nutrition(
  exp: Expansion,
  lib: Library,
  facts: NutritionFacts,
  requested: readonly string[] = [],
): NutritionEstimate {
  return estimateNutrition(exp, lib, facts, visitNode, requested);
}

/** @experimental */
export interface ShoppingLine {
  readonly product: string;
  /** One display string per measure (volume, mass, count, named unit) that could not be combined. */
  readonly totals: readonly string[];
  /** What remains from a retail package after meeting the high end of the need. */
  readonly surplus?: string;
  readonly parts: readonly { path: string; qty: string }[];
  /** Each batch requirement contributes independently, even if the displayed text matches. */
  readonly unquantified: readonly { path: string; text: string; batchRequirement?: true }[];
}

/** @experimental */
export interface ShoppingList {
  readonly lines: readonly ShoppingLine[];
}

/** @experimental */
export interface RoundPanSet {
  readonly shape: "round";
  readonly count: string;
  readonly diameter: string;
}

/** @experimental */
export interface PanAreaScale {
  /** The exact ingredient-scale factor that preserves batter depth in the target pans (internal; never shown as is). */
  readonly factor: Rational;
  /** For the cook, when the requested scale changes batter depth: scale the batter by the area instead ("down about 15%"). The cook confirms. */
  readonly suggestion?: string;
  /** Present when the requested scale changes batter depth and may change bake time. */
  readonly warning?: string;
}

/**
 * Suggests a scale from round-pan area (G8 v1: advisory, the cook confirms); it never changes the selected pans or bake time.
 * @experimental
 */
export function panAreaScale(source: RoundPanSet, target: RoundPanSet, requestedScale: string): PanAreaScale {
  const panCount = (count: string) => {
    if (!/^[1-9]\d*$/.test(count)) throw new Error(`pan count must be a positive integer: ${count}`);
    return BigInt(count);
  };
  const diameterRatio = quantityRatio(parseQuantity(target.diameter), parseQuantity(source.diameter));
  if (!diameterRatio || cmp(diameterRatio, ZERO) <= 0) throw new Error("pan diameters must be positive and comparable");
  const requested = quantityRatio(parseQuantity(requestedScale), parseQuantity("1"));
  if (!requested || cmp(requested, ZERO) <= 0)
    throw new Error(`requested scale must be a positive dimensionless quantity: ${requestedScale}`);

  const factor = mul(rat(panCount(target.count), panCount(source.count)), mul(diameterRatio, diameterRatio));
  const size = (d: string) => {
    const t = parseQuantity(d).terms[0]!;
    return t.unit === "[in_i]" && !t.hi ? `${displayRational(t.lo)}-inch` : displayQuantity(parseQuantity(d));
  };
  const pans = (p: RoundPanSet) => `${p.count} ${size(p.diameter)} round pan${p.count === "1" ? "" : "s"}`;
  return cmp(requested, factor) === 0
    ? { factor }
    : {
        factor,
        suggestion: `scale the batter ${displayScale(factor)} for ${pans(target)}`,
        warning: `the batter scale (${displayScale(requested)}) doesn't match ${pans(target)} (they'd want ${displayScale(factor)}); batter depth will change and bake time needs reassessment. The selected pans are kept.`,
      };
}

/** @experimental */
export interface BatchSize {
  /** What is made: the parent's demand when nothing is left over and the two compare, else in the param's units. */
  readonly made: Quantity;
  /** How many of the sub-recipe's own batches that is. */
  readonly batches: Rational;
  /** The waste: what is made and not drawn, in the parent's units (a shared batch's: the param's). */
  readonly left?: Quantity;
}

/** @experimental */
export interface TrimSuggestion {
  /** The use's path, or the shared batch's. */
  readonly at: string;
  readonly product: string;
  readonly impl: string;
  /** As the recipe is written. */
  readonly before: BatchSize;
  /** Made only as large as the meal draws. */
  readonly after: BatchSize;
  /** Why something is still left over: whole batches (the param's `step`) or `applies.min`. */
  readonly limit?: "step" | "min";
  /** Byproduct ports a parent also draws: a smaller batch makes less of them, so check there is enough. */
  readonly alsoDraws: readonly string[];
}

/** @experimental */
export interface TrimResult {
  readonly suggestions: readonly TrimSuggestion[];
  /** Problems that only the smaller batches have. */
  readonly issues: readonly string[];
}

/**
 * Suggests how large to make each sub-recipe so the least is wasted (#129). Advisory: it changes no pin,
 * requested scale, or recipe; the cook or author confirms.
 * @experimental
 */
export function trimBatches(lib: Library, rootId: string, opts: Omit<ExpandOptions, "trim"> = {}): TrimResult {
  const before = expand(lib, rootId, opts);
  const after = expand(lib, rootId, { ...opts, trim: true });
  /** One sub-recipe's batch in an expansion, with the recipe's param that sizes it. */
  const batchOf = (exp: Expansion, at: string) => {
    const sel = exp.selections.find((x) => x.at === at);
    const impl = sel && lib.implementations.get(sel.impl);
    const node = exp.nodes.find((n) => n.path.startsWith(`${at}/`) && !n.path.slice(at.length + 1).includes("/"));
    const found = impl && demandParam(impl, sel.measured);
    if (!sel || !node || !found) return undefined;
    const [pname, param] = found;
    const whole = scaleQuantity(parseQuantity(param.default), node.factor);
    const approx = sel.demand.terms.some((t) => t.approx);
    const inParam = approx ? { terms: whole.terms.map((t) => ({ ...t, approx })) } : whole;
    // With nothing left over, the parent's demand is what's made: "48 g" reads better than the same in kg.
    const asked = !sel.surplus && compareQuantities(sel.demand, inParam) !== undefined;
    const size: BatchSize = {
      made: asked ? sel.demand : inParam,
      batches: node.factor,
      ...(sel.surplus ? { left: sel.surplus } : {}),
    };
    const limit = param.step ? "step" : impl.applies?.[pname]?.min ? "min" : undefined;
    return { size, limit } as const;
  };
  const drawn = byproductDraws(after);
  const suggestions = after.selections.flatMap((s): TrimSuggestion[] => {
    // A batch member's amounts are its batch's.
    if (s.batch !== undefined) return [];
    const [was, now] = [batchOf(before, s.at), batchOf(after, s.at)];
    if (!was || !now) return [];
    return [
      {
        at: s.at,
        product: s.product,
        impl: s.impl,
        before: was.size,
        after: now.size,
        ...(now.size.left && now.limit ? { limit: now.limit } : {}),
        alsoDraws: [...(drawn.get(s.at) ?? [])].sort(compareCodeUnits),
      },
    ];
  });
  return { suggestions, issues: after.issues.filter((i) => !before.issues.includes(i)) };
}

/** Sub-recipe path (a shared batch's for its members) -> the byproduct ports steps draw as "use.port". */
function byproductDraws(exp: Expansion): Map<string, Set<string>> {
  const uses = new Map(exp.selections.map((s) => [s.at, s.batch ?? s.at]));
  const draws = new Map<string, Set<string>>();
  for (const n of exp.nodes) {
    if (!("in" in n.node) || !n.node.in) continue;
    const prefix = n.path.slice(0, n.path.lastIndexOf("/") + 1);
    for (const item of n.node.in) {
      const ref = refOf(item);
      const dot = ref.lastIndexOf(".");
      const at = dot < 0 ? undefined : uses.get(prefix + ref.slice(0, dot));
      if (at !== undefined) draws.set(at, (draws.get(at) ?? new Set()).add(ref.slice(dot + 1)));
    }
  }
  return draws;
}

interface Acc {
  base: Rational;
  hiBase: Rational;
  /** Unit of the largest positive lower bound, or the first range if all start at zero. */
  unit?: string;
  biggest: Rational;
  approx: boolean;
}

/**
 * One Cook's expansion and its identity in the shopping calculation.
 * @experimental
 */
export interface ShoppingCook {
  readonly cook: string;
  readonly exp: Expansion;
  /** Check batches against this Cook's pinned recipes. The shared library still supplies shopping and pantry facts. */
  readonly library?: Library;
  /** Explicit bindings to this Cook's inventory. When supplied these replace capacity, even on gaps. */
  readonly batchBindings?: CookBatchBindings;
  /** Additional consumables per batch, keyed by expanded operation path. Exclude needs already in recipe inputs. */
  readonly capacity?: ReadonlyMap<string, CapacityRequirement>;
}

/**
 * One supplied or remaining pantry balance in its original measures.
 * @experimental
 */
export interface PantryEntry {
  readonly product: string;
  readonly qty: Quantity;
}

/**
 * One Cook's original contribution before pantry deductions and purchase rounding.
 * @experimental
 */
export interface ShoppingContribution {
  readonly cook: string;
  readonly path: string;
  readonly qty: Quantity;
}

/**
 * Exact demand and pantry deductions in one demand measure.
 * @experimental
 */
export interface ShoppingMeasure {
  readonly demand: Term;
  readonly used: Term;
  readonly need: Term;
}

/**
 * A purchase and its surplus in the selected purchase unit.
 * @experimental
 */
export interface ShoppingPurchase {
  readonly total: string;
  readonly packageSurplus?: string;
  readonly need: Term;
  readonly buy: Term;
  readonly surplus: Term;
}

/**
 * One Product's original contributions, pantry deductions and purchases.
 * @experimental
 */
export interface ShoppingBalance {
  readonly product: string;
  readonly contributions: readonly ShoppingContribution[];
  /** Only exact, supported point demands participate in deductions. */
  readonly measures: readonly ShoppingMeasure[];
  readonly purchases: readonly ShoppingPurchase[];
}

/**
 * Combined shopping list, Product balances and unspent pantry entries.
 * @experimental
 */
export interface PantryShoppingList {
  readonly list: ShoppingList;
  readonly balances: readonly ShoppingBalance[];
  readonly remaining: readonly PantryEntry[];
  /** Unresolved capacity requirements, prefixed with the Cook id. Omitted when all are resolved. */
  readonly issues?: readonly string[];
}

/**
 * Combined list of everything to buy: leaf inputs and chosen options, excluding utility and parent-fed inputs.
 * With a library, one Product's amounts in different dimensions merge through its conversion facts.
 * @experimental
 */
export function shoppingList(exp: Expansion, lib?: Library): ShoppingList {
  return shoppingListForCooks([{ cook: "", exp }], lib).list;
}

interface ShoppingGroup {
  contributions: ShoppingContribution[];
  unquantified: ShoppingLine["unquantified"][number][];
}

interface StockTerm {
  readonly original: Term;
  left: Rational;
}

interface StockEntry {
  readonly product: string;
  readonly usable: boolean;
  readonly terms: StockTerm[];
}

/**
 * Combines Cooks' demand, spends supplied pantry balances once and rounds the remaining purchases.
 * Supply `batchBindings` to check explicit assignments against each Cook's confirmed inventory.
 * The lower-level `capacity` option accepts precomputed demand, item ids and a common usable fill.
 * Shopping neither assigns equipment nor reserves it in the schedule.
 * Per-batch inputs with unknown totals stay unquantified. Check `issues` for missing data.
 * @experimental
 */
export function shoppingListForCooks(
  cooks: readonly ShoppingCook[],
  lib?: Library,
  pantry: readonly PantryEntry[] = [],
): PantryShoppingList {
  const issues: string[] = [];
  const groups = new Map<string, ShoppingGroup>();
  const stock: StockEntry[] = pantry.map(({ product, qty }) => ({
    product,
    usable: usablePantryQuantity(qty),
    terms: qty.terms.map((original) => ({ original, left: original.lo })),
  }));

  const groupFor = (product: string): ShoppingGroup => {
    const group = groups.get(product) ?? { contributions: [], unquantified: [] };
    groups.set(product, group);
    return group;
  };
  const addBatchNote = (product: string, path: string, text: string) => {
    groupFor(product).unquantified.push({ path, text, batchRequirement: true });
  };
  for (const { cook, exp, library: cookLibrary, capacity, batchBindings } of cooks) {
    const add1 = (product: string, path: string, q: Quantity | undefined, text?: string) => {
      const group = groupFor(product);
      if (q) group.contributions.push({ cook, path, qty: q });
      else group.unquantified.push({ path, text: text ?? "to taste" });
    };
    let needsBatches = !!(batchBindings?.operations.size ?? capacity?.size);
    for (const n of exp.nodes) {
      if (n.perBatch) needsBatches = true;
      else visitNode(n, add1);
    }
    if (needsBatches) {
      const library = cookLibrary ?? lib ?? buildLibrary([]);
      const result = batchBindings
        ? planCookBatches(exp, library, batchBindings)
        : planCapacityBatches(exp, library, capacity ?? new Map());
      for (const issue of result.issues) issues.push(cook ? `${cook}: ${issue}` : issue);
      for (const { path, consumables } of result.plans) {
        for (const { product, input, qty } of consumables) {
          // Purchase rounding would discard a one-sided bound on the per-batch amount.
          if (qty.terms.some((t) => t.bound)) addBatchNote(product, input ?? path, displayQuantity(qty));
          else add1(product, input ?? path, qty);
        }
      }
      for (const { input, product, slot, qty, gaps } of result.unresolved ?? []) {
        addBatchNote(product, input, `${displayQuantity(qty)} per ${slot} batch (total unknown — ${gaps.join(", ")})`);
      }
    }
  }

  const lines: ShoppingLine[] = [];
  const balances: ShoppingBalance[] = [];

  for (const [product, group] of [...groups.entries()].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const facts = lib ? conversionsOf(lib, product) : [];
    const terms = group.contributions.flatMap(({ qty }) => qty.terms);
    const available = stock
      .filter((entry) => entry.product === product && entry.usable)
      .flatMap((entry) => entry.terms);

    const { measures, outstanding } = deductStock(terms, available, facts);
    const purchases = shoppingPurchases(product, outstanding, facts, lib);
    const parts = group.contributions.map(({ path, qty }) => ({
      path,
      qty: displayQuantity(lib ? shownQuantity(lib, product, qty) : qty),
    }));

    lines.push({
      product,
      totals: purchases.map((purchase) => purchase.total),
      ...(purchases[0]?.packageSurplus ? { surplus: purchases[0].packageSurplus } : {}),
      parts,
      unquantified: group.unquantified,
    });
    balances.push({ product, contributions: group.contributions, measures, purchases });
  }

  const remaining: PantryEntry[] = [];
  for (const entry of stock) {
    const terms = entry.terms
      .filter(({ left }) => !entry.usable || cmp(left, ZERO) > 0)
      .map(({ original, left }) => ({ ...original, lo: left }));
    if (terms.length > 0) remaining.push({ product: entry.product, qty: { terms } });
  }

  return { list: { lines }, balances, remaining, ...(issues.length ? { issues } : {}) };
}

/** A stock balance can only be spent when every term represents an exact amount.
 * @experimental
 */
export function usablePantryQuantity(qty: Quantity): boolean {
  return qty.terms.length > 0 && qty.terms.every(exactPoint);
}

function exactPoint(t: Term): boolean {
  return (
    !t.approx && t.bound === undefined && t.hi === undefined && cmp(t.lo, ZERO) >= 0 && termToBase(t) !== undefined
  );
}

/** Only single, exact point quantities can establish a conversion for pantry deductions. */
function exactFactSide(value: string): boolean {
  const { terms } = parseQuantity(value);
  const [term] = terms;
  return terms.length === 1 && term !== undefined && exactPoint(term);
}

interface DemandBalance {
  readonly demand: Term;
  left: Rational;
  converted: boolean;
}

/**
 * Spend each stock term in its original unit, preferring matching measures before Product conversions.
 * A converted result's approximate flag describes the conversion, not the supplied stock's eligibility.
 */
function deductStock(
  terms: readonly Term[],
  stock: readonly StockTerm[],
  facts: Facts,
): { measures: ShoppingMeasure[]; outstanding: readonly Term[] } {
  const exact = terms.filter(exactPoint);
  const demands: DemandBalance[] = [...accumulate(exact).values()].map((a) => {
    const demand = totalTerm(a);
    return { demand, left: demand.lo, converted: false };
  });

  const usableFacts = stock.length ? facts.filter((f) => exactFactSide(f.qty) && exactFactSide(f.equals)) : [];

  for (const sameMeasure of [true, false]) {
    for (const balance of demands) {
      const target = balance.demand;
      for (const entry of stock) {
        if (cmp(balance.left, ZERO) === 0) break;
        if (cmp(entry.left, ZERO) === 0) continue;
        if ((measureKey(entry.original) === measureKey(target)) !== sameMeasure) continue;

        const source = { ...entry.original, lo: entry.left };
        const converted = convertQuantity({ terms: [source] }, { terms: [target] }, usableFacts)?.terms[0];
        if (!converted || cmp(converted.lo, ZERO) <= 0) continue;

        const taken = cmp(converted.lo, balance.left) <= 0 ? converted.lo : balance.left;
        // The same fraction of the source stock was spent. No reverse conversion or rounding.
        const spent = mul(entry.left, div(taken, converted.lo));
        entry.left = sub(entry.left, spent);
        balance.left = sub(balance.left, taken);
        balance.converted ||= converted.approx;
      }
    }
  }

  const measures = demands.map(({ demand, left, converted }): ShoppingMeasure => ({
    demand,
    used: { ...demand, lo: sub(demand.lo, left), approx: converted },
    need: { ...demand, lo: left, approx: converted && cmp(left, ZERO) > 0 },
  }));

  // Preserve the original term order and purchase-unit selection when nothing was spent.
  if (measures.every(({ used }) => cmp(used.lo, ZERO) === 0)) return { measures, outstanding: terms };

  const outstanding: Term[] = [];
  const changed = new Map<MeasureKey, Term>();
  for (const { demand, used, need } of measures) {
    if (cmp(used.lo, ZERO) > 0) changed.set(measureKey(demand), need);
  }

  const emitted = new Set<MeasureKey>();
  for (const term of terms) {
    const key = measureKey(term);
    const replacement = changed.get(key);
    if (!exactPoint(term) || !replacement) {
      outstanding.push(term);
    } else if (!emitted.has(key)) {
      emitted.add(key);
      if (cmp(replacement.lo, ZERO) > 0) outstanding.push(replacement);
    }
  }
  return { measures, outstanding };
}

/** Apply the existing shopping-list purchase and pinch-display rules to outstanding demand. */
function shoppingPurchases(product: string, demand: readonly Term[], facts: Facts, lib?: Library): ShoppingPurchase[] {
  const terms = lib ? merged(demand, facts) : demand;
  const bought = lib && inPurchaseUnits(terms, lib.products.get(product)?.purchase_units ?? [], facts);
  if (bought) return [bought];

  return [...accumulate(terms).values()].map((a) => {
    if (a.unit !== "{pinch}" || !lib) return showTotal(a);
    const [t] = shownQuantity(lib, product, {
      terms: [{ approx: a.approx, lo: a.base, hi: a.hiBase, unit: a.unit }],
    }).terms;
    const [measured] = t && t.unit !== a.unit ? accumulate([t]).values() : [];
    return showTotal(measured ?? a);
  });
}

type Facts = Parameters<typeof convertQuantity>[2];

/** Keep tiny needs in their own unit. Rounding a package fraction to an eighth can multiply the demand. */
function exactAmount(t: Term): string {
  const show = (n: Rational) => (isKitchen(n) ? displayRational(n) : formatRational(n));
  const many = cmp(t.hi ?? t.lo, rat(1)) > 0;
  const def = t.unit && !isNamedUnit(t.unit) ? unitDef(t.unit) : undefined;
  const name = t.unit?.slice(1, -1) ?? "";
  const label = def ? (many ? def.plural : def.singular) : many && name ? pluralizeNamed(name) : name;
  return `${t.approx ? "about " : ""}${show(t.lo)}${t.hi ? "–" + show(t.hi) : ""}${label ? " " + label : ""}`;
}

/** The total in the biggest purchase unit that wastes at most one of the smallest (6 sticks, not 2 lb, for 5½ sticks). */
function inPurchaseUnits(terms: readonly Term[], units: readonly string[], facts: Facts): ShoppingPurchase | undefined {
  const totals: { unit: string; lo: Rational; hi: Rational; approx: boolean }[] = [];
  for (const unit of units) {
    let lo = ZERO,
      hi = ZERO,
      approx = false;
    for (const t of terms) {
      const c = convertQuantity({ terms: [t] }, { terms: [{ approx: false, lo: rat(1), unit }] }, facts)?.terms[0];
      // The waste rule measures against the smallest purchase unit, so one the need can't reach
      // means no purchase unit can be picked: the list keeps the amounts as written.
      if (!c) return undefined;
      [lo, hi, approx] = [add(lo, c.lo), add(hi, c.hi ?? c.lo), approx || c.approx];
    }
    if (cmp(hi, ZERO) > 0) totals.push({ unit, lo, hi, approx });
  }
  if (!totals.length) return undefined;
  // More of a unit means a smaller unit; the most is the smallest.
  totals.sort((a, b) => cmp(a.hi, b.hi));
  const smallest = totals[totals.length - 1]!;
  const pick = totals.find((t) => cmp(mul(sub(ceil(t.hi), t.hi), div(smallest.hi, t.hi)), rat(1)) <= 0) ?? smallest;
  const purchase = formatBuy(pick.unit, pick.lo, pick.hi, pick.approx);
  if (pick.unit !== "{bag}" && pick.unit !== "{dozen}") return purchase;
  const size = facts.find((f) => f.qty === "1 " + pick.unit)?.equals;
  const sums = accumulate(terms);
  const [sum] = sums.values();
  if (!size || !sum || sums.size !== 1) return purchase;
  const count = ceil(pick.hi);
  const label = pick.unit === "{bag}" ? "× " + displayQuantity(parseQuantity(size)) + " bag" : "dozen";
  const amount = totalTerm(sum);
  const countUnit = facts.find((f) => f.qty === "1" && f.equals === size.replace(/^\d+ /, "1 "))?.equals;
  const unit = countUnit && parseQuantity(countUnit).terms[0]?.unit;
  const need = !amount.unit && unit ? { ...amount, unit } : amount;
  const surplus = mul(div(need.hi ?? need.lo, pick.hi), sub(count, pick.hi));
  return {
    ...purchase,
    total: `${displayRational(count)} ${label} (need ${exactAmount(need)})`,
    ...(cmp(surplus, ZERO) > 0
      ? { packageSurplus: exactAmount({ lo: surplus, approx: need.approx, ...(need.unit ? { unit: need.unit } : {}) }) }
      : {}),
  };
}

function accumulate(terms: readonly Term[]): Map<MeasureKey, Acc> {
  const acc = new Map<MeasureKey, Acc>();
  for (const t of terms) {
    const b = termToBase(t);
    if (!b) continue;
    const a = acc.get(b.key) ?? { base: ZERO, hiBase: ZERO, biggest: ZERO, approx: false };
    a.base = add(a.base, b.lo);
    a.hiBase = add(a.hiBase, b.hi ?? b.lo);
    a.approx ||= t.approx;
    if (cmp(b.lo, a.biggest) > 0) {
      a.biggest = b.lo;
      if (t.unit) a.unit = t.unit;
    } else if (b.hi && t.unit) a.unit ??= t.unit;
    acc.set(b.key, a);
  }
  return acc;
}

/** Re-expresses every term in one measure, if the Product's facts allow; the measure with the most contributions wins. */
function merged(terms: readonly Term[], facts: Facts): readonly Term[] {
  const keys = [...new Set(terms.map(measureKey))];
  if (keys.length < 2 || !facts.length) return terms;
  const count = (k: MeasureKey) => terms.filter((t) => measureKey(t) === k).length;
  for (const key of [...keys].sort((a, b) => count(b) - count(a))) {
    const like = { terms: [terms.find((t) => measureKey(t) === key)!] };
    const out = terms.map((t) => (measureKey(t) === key ? t : convertQuantity({ terms: [t] }, like, facts)?.terms[0]));
    if (out.every((t) => t !== undefined)) return out;
  }
  return terms;
}

function visitNode(n: XNode, add1: AddIngredient): void {
  const node = n.node;
  if (node.kind === "input") {
    if (node.utility || n.boundFrom) return;
    add1(n.product ?? node.product, n.path, n.qty, undefined, n.measuredState);
  } else if (node.kind === "use" && (n.bought || n.unresolved)) {
    add1(node.product, n.path, n.qty, undefined, n.measuredState);
  } else if (node.kind === "choice" && n.option !== undefined) {
    const opt = node.options[n.option]!;
    if ("select" in opt || "inline" in opt) return;
    const path = `${n.path}:${n.option}`;
    if (n.blend) {
      for (const input of n.blend) add1(input.product, path, input.qty, undefined, input.measuredState);
    } else if (opt.product) add1(opt.product, path, n.qty, opt.qty_text, n.measuredState);
  }
}

/** Re-express an accumulated measure in its selected shopping unit. */
function totalTerm(a: Acc): Term {
  const def = a.unit && !isNamedUnit(a.unit) ? unitDef(a.unit) : undefined;
  const per = def ? def.toBase! : rat(1);
  const lo = div(a.base, per);
  const hi = div(a.hiBase, per);
  return {
    approx: a.approx,
    lo,
    ...(cmp(lo, hi) !== 0 ? { hi } : {}),
    ...(a.unit ? { unit: a.unit } : {}),
  };
}

function showTotal(a: Acc): ShoppingPurchase {
  const t = totalTerm(a);
  return formatBuy(t.unit, t.lo, t.hi ?? t.lo, t.approx);
}

/** Buy enough for the upper bound and retain the exact need and purchase surplus separately. */
function formatBuy(unit: string | undefined, lo: Rational, exact: Rational, approx: boolean): ShoppingPurchase {
  const def = unit && !isNamedUnit(unit) ? unitDef(unit) : undefined;
  const buy = ceil(exact);
  const name = def
    ? cmp(buy, rat(1)) > 0
      ? def.plural
      : def.singular
    : unit
      ? cmp(buy, rat(1)) > 0
        ? pluralizeNamed(unit.slice(1, -1))
        : unit.slice(1, -1)
      : "";
  const show = (r: Rational) => displayRational(approx ? roundKitchen(r) : r);
  const need = cmp(lo, exact) === 0 ? show(exact) : `${show(lo)}–${show(exact)}`;
  const note = cmp(buy, exact) === 0 && cmp(lo, exact) === 0 ? "" : ` (need ${approx ? "about " : ""}${need})`;
  const measure = unit ? { unit } : {};
  const range = cmp(lo, exact) !== 0;

  return {
    total: `${displayRational(buy)}${name ? " " + name : ""}${note}`,
    need: { ...measure, approx, lo, ...(range ? { hi: exact } : {}) },
    buy: { ...measure, approx: false, lo: buy },
    surplus: {
      ...measure,
      approx,
      lo: sub(buy, exact),
      ...(range ? { hi: sub(buy, lo) } : {}),
    },
  };
}

/**
 * Combine ingredient contributions before pack sizes, pantry or purchase rounding.
 * Keep unrelated measures separate when the product has no conversion fact.
 * @experimental
 */
export function recipeIngredients(exp: Expansion, lib: Library): readonly ShoppingLine[] {
  const { list, balances } = shoppingListForCooks([{ cook: "", exp }], lib);
  const totals = new Map(
    balances.map(({ product, contributions }) => {
      const terms = merged(
        contributions.flatMap((c) => c.qty.terms),
        conversionsOf(lib, product),
      );
      const amounts = [...accumulate(terms).values()].map((a) =>
        displayQuantity(shownQuantity(lib, product, { terms: [totalTerm(a)] })),
      );
      return [product, amounts] as const;
    }),
  );
  return list.lines.map(({ product, parts, unquantified }) => ({
    product,
    parts,
    unquantified,
    totals: totals.get(product) ?? [],
  }));
}

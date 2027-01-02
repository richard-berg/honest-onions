// Scores a converted recipe graph against a gold one (ADR-006's eval harness, #53). The gold side is r-FG's
// projection (`flowGraph` in corpora) or a hand-converted bundle (`bundleGraph`). Graphs are compared as
// partial orders, never as one sequence: gold nodes are aligned to converted ones, several to one where the
// conversion's steps are coarser, and then edges and precedence are compared.
import { branchOwners, buildLibrary, expand, nodeOfRef, refOf, unusableRecipe } from "@honestonions/engines/core";
import {
  formatQuantity,
  isCanonicalQuantity,
  parseQuantity,
  quantityToBase,
  termToBase,
  type Bundle,
  type Implementation,
  type InputNode,
  type Node,
  type Quantity,
} from "@honestonions/recipe-schema";

import { lexicon } from "./references.ts";

/** How a gold edge depends on coreference; none means the source names the food directly. */
export type Via = "eq" | "part" | "set";

export interface ScoredNode {
  readonly id: string;
  /** A gold mention's words; a converted ingredient's Product and prep, or a step's technique and text. */
  readonly text: string;
  /** The source steps the node comes from, 1-based; with no `lines` either, the source doesn't say it. */
  readonly steps: readonly number[];
  /** The ingredient lines it cites, 1-based; left out by a gold graph that has none to cite (a corpus's). */
  readonly lines?: readonly number[];
  readonly technique?: string;
  readonly product?: string;
  readonly qty?: string;
  readonly measured?: InputNode["measured"];
  /** The cook may leave it out. */
  readonly optional?: boolean;
  /** The same amount measured another way: "2 tsp" of zest, beside the lemon to buy. */
  readonly equivalent?: string;
  readonly equivalentMeasured?: InputNode["measured"];
}

export interface ScoredEdge {
  readonly from: string;
  readonly to: string;
  readonly label: "data" | "after";
  readonly via?: Via | undefined;
}

export interface ScoredGraph {
  readonly ingredients: readonly ScoredNode[];
  readonly ops: readonly ScoredNode[];
  readonly edges: readonly ScoredEdge[];
  /** Direct draws before collapsing parallel edges or bypassing steps. Corpus graphs have no amounts. */
  readonly draws?: readonly Draw[];
}

interface Draw {
  /** Full source reference, including the port. */
  readonly ref: string;
  readonly to: string;
  readonly qty: string | undefined;
}

/** Matches out of a total; kept as counts so that recipes add up (micro-average). */
export interface Count {
  readonly hit: number;
  readonly total: number;
}

export interface Score {
  readonly ops: Count;
  readonly ingredients: Count;
  /** Converted data edges that the gold graph has. */
  readonly dataPrecision: Count;
  /** Gold data edges the conversion has: all, then by coreference and by what they start at. */
  readonly dataRecall: Count;
  readonly directRecall: Count;
  readonly eqRecall: Count;
  readonly partRecall: Count;
  readonly setRecall: Count;
  readonly ingredientEdgePrecision: Count;
  readonly ingredientEdgeRecall: Count;
  readonly stepEdgePrecision: Count;
  readonly stepEdgeRecall: Count;
  readonly afterPrecision: Count;
  readonly afterRecall: Count;
  /** Pairs "this step comes before that one", over aligned steps. */
  readonly orderPrecision: Count;
  readonly orderRecall: Count;
  /** Gold edges inside one converted step: coarser steps, so neither hit nor miss. */
  readonly merged: number;
  /** Amounts equal after unit conversion, and written in the same unit, over gold ingredients with an amount. */
  readonly quantity: Count;
  readonly unit: Count;
  /** Explicit before/after labels on input amounts and their equivalents. */
  readonly measurementOrder: Count;
  /** Measured portions of one source drawn by distinct steps. */
  readonly dividedAmount: Count;
  readonly product: Count;
  /**
   * Converted optional ingredients and steps that gold marks optional, and gold ones the conversion marks.
   * Both are empty against a corpus gold graph, which can't mark any.
   */
  readonly optionalPrecision: Count;
  readonly optionalRecall: Count;
  /** Converted steps with a duration that parses, is positive, and is plausible for a kitchen. */
  readonly time: Count;
}

const MAX_SECONDS = 72n * 3600n;
const MAX_ACTIVE_SECONDS = 4n * 3600n;

/** The same source can be drawn more than once in one step. */
function inputKey(op: string, index: number): string {
  return `${op} in ${index}`;
}

/** Resolve rates and param references at the authored yield, before rounding counts for purchase. */
function defaultAmounts(bundle: Bundle, impl: Implementation): Map<string, string> {
  const amounts = new Map<string, string>();
  if (unusableRecipe(impl).issues.length > 0) return amounts;
  const expanded = expand(buildLibrary([bundle]), impl.id);
  const record = (key: string, qty: Quantity | "remainder" | undefined) => {
    if (qty === undefined || qty === "remainder") return;
    // A zero parameter can collapse a rate range to equal endpoints.
    const value = formatQuantity(qty);
    if (isCanonicalQuantity(value)) amounts.set(key, value);
  };
  for (const node of expanded.nodes) {
    record(node.path, node.exact ?? node.qty);
    // An absent contribution can change the positions of subsequent draws.
    // Match the authored positions only if expansion kept every input.
    if (node.path !== node.node.id || node.node.kind !== "op" || node.node.in?.length !== node.inputs.length) continue;
    for (const [index, input] of node.inputs.entries()) record(inputKey(node.path, index), input.qty);
  }
  return amounts;
}

/** The numbers of one kind that a node's spans cite: "src-x step 2", "src-x ingredient 3". */
function cited(node: Node, kind: "step" | "ingredient"): number[] {
  const pattern = new RegExp(`\\s${kind} (\\d+)$`);
  const spans = node.provenance?.spans ?? [];
  return [...new Set(spans.flatMap((span) => pattern.exec(span)?.[1] ?? []).map(Number))];
}

/** A bundle's one recipe as a graph to score, or to score against. */
export function bundleGraph(bundle: Bundle): ScoredGraph {
  const impl = bundle.implementations[0];
  if (impl === undefined) return { ingredients: [], ops: [], edges: [] };
  const owners = branchOwners(impl);
  const slugs = new Map(bundle.products?.map((p) => [p.id, p.slug]));
  let resolved: Map<string, string> | undefined;
  const resolve = (key: string, qty: string | undefined) => {
    if (qty === undefined || qty === "remainder") return undefined;
    if (isCanonicalQuantity(qty)) return qty;
    resolved ??= defaultAmounts(bundle, impl);
    return resolved.get(key);
  };
  const ops: ScoredNode[] = [];
  const ingredients: ScoredNode[] = [];
  const edges: ScoredEdge[] = [];
  const draws: Draw[] = [];
  // Discards have no alignable node on either side. Exclude their edges before bypassing inferred steps.
  const discards = new Set(impl.nodes.filter((n) => n.kind === "discard").map((n) => n.id));
  const edge = (from: string, to: string, label: ScoredEdge["label"]) => {
    if (!discards.has(from)) edges.push({ from, to, label });
  };
  for (const node of impl.nodes) {
    if (node.kind === "op") {
      for (const [index, item] of (node.in ?? []).entries()) {
        const ref = refOf(item);
        edge(nodeOfRef(ref), node.id, "data");
        const qty = typeof item === "string" || item.as_needed ? undefined : item.qty;
        draws.push({ ref, to: node.id, qty: resolve(inputKey(node.id, index), qty) });
      }
      for (const from of node.after ?? []) edge(from, node.id, "after");
      const technique = lexicon.techniques.get(node.technique)?.slug ?? "";
      ops.push({
        id: node.id,
        technique,
        text: `${technique} ${node.text}`,
        steps: cited(node, "step"),
        lines: cited(node, "ingredient"),
        ...(owners.has(node.id) ? { optional: true } : {}),
      });
    } else if (node.kind !== "discard") {
      if (node.kind === "choice" && Object.values(node.options).some((o) => "inline" in o)) continue;
      const qty = node.kind === "choice" ? undefined : resolve(node.id, node.qty);
      const product = node.kind === "choice" ? undefined : node.product;
      ingredients.push({
        id: node.id,
        text: [node.id, product && slugs.get(product), "prep" in node ? node.prep : undefined]
          .filter((w) => w !== undefined)
          .join(" "),
        steps: cited(node, "step"),
        lines: cited(node, "ingredient"),
        ...(product === undefined ? {} : { product }),
        ...(qty === undefined ? {} : { qty }),
        ...(node.kind === "input" && qty !== undefined && node.measured ? { measured: node.measured } : {}),
        ...(owners.has(node.id) ? { optional: true } : {}),
        ...(node.kind === "input" && node.equivalent !== undefined
          ? { equivalent: node.equivalent.qty, equivalentMeasured: node.equivalent.measured }
          : {}),
      });
    }
  }
  // An ingredient belongs to the steps that take it, directly or once prepped, as well as the ones it cites.
  const taken = withoutOps(
    ops.filter((op) => op.steps.length === 0),
    edges,
  );
  const opSteps = new Map(ops.map((op) => [op.id, op.steps]));
  const alignable = new Set([...ingredients, ...ops.filter(isSaid)].map((n) => n.id));
  return {
    ops,
    draws: draws.filter((d) => alignable.has(nodeOfRef(d.ref)) && alignable.has(d.to)),
    ingredients: ingredients.map((ingredient) => ({
      ...ingredient,
      steps: [
        ...new Set([
          ...ingredient.steps,
          ...taken.flatMap((edge) => (edge.from === ingredient.id ? (opSteps.get(edge.to) ?? []) : [])),
        ]),
      ],
    })),
    // No gold graph can have a step the source doesn't say: one that cites no step and no ingredient line.
    edges: withoutOps(
      ops.filter((op) => !isSaid(op)),
      edges,
    ),
  };
}

/** Whether the source says a step: in its steps, or as work on an ingredient line ("onions, chopped"). */
function isSaid(op: ScoredNode): boolean {
  return op.steps.length > 0 || (op.lines?.length ?? 0) > 0;
}

/** Bypasses some steps: a → dropped → b becomes a → b. */
function withoutOps(dropped: readonly ScoredNode[], edges: readonly ScoredEdge[]): ScoredEdge[] {
  let rest = [...edges];
  for (const op of dropped) {
    const into = rest.filter((edge) => edge.to === op.id);
    const out = rest.filter((edge) => edge.from === op.id);
    rest = rest.filter((edge) => edge.to !== op.id && edge.from !== op.id);
    for (const a of into) {
      for (const b of out) {
        const label = a.label === "data" && b.label === "data" ? "data" : "after";
        rest.push({ from: a.from, to: b.to, label });
      }
    }
  }
  return unique(rest);
}

function edgeKey(e: ScoredEdge): string {
  return `${e.from} ${e.to} ${e.label}`;
}

function unique(edges: readonly ScoredEdge[]): ScoredEdge[] {
  return [...new Map(edges.map((e) => [edgeKey(e), e])).values()];
}

/** Words cut to a rough stem, so that "beating" meets "beat" and "apples" meets "apple". */
function stems(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(
    words.map((word) => {
      const cut = word.length > 3 ? word.replace(/(ing|ed|es|s)$/, "") : word;
      return cut.replace(/(.)\1$/, "$1").replace(/e$/, "");
    }),
  );
}

function shared(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  return [...a].filter((word) => b.has(word)).length;
}

/**
 * Each gold step goes to a converted step from the same source step: by its verb, else by its place there.
 * One that cites only an ingredient line goes to a converted step citing that line. If that step also cites a
 * source step, it must share the verb, or work on that line's food alone and not be a gold step of its own.
 */
function alignOps(goldGraph: ScoredGraph, convertedGraph: ScoredGraph): Map<string, string> {
  const gold = goldGraph.ops;
  const converted = convertedGraph.ops;
  const matches = new Map<string, string>();
  for (const op of gold) {
    const step = op.steps[0];
    const words = stems(op.technique ?? op.text);
    const onLine = (other: ScoredNode): boolean => other.lines?.some((l) => op.lines?.includes(l)) ?? false;
    const peers = gold.filter((o) => (step === undefined ? o.steps.length === 0 && onLine(o) : o.steps[0] === step));
    const isPrep = (c: ScoredNode): boolean => {
      const verb = stems(c.technique ?? "");
      if (c.steps.length === 0 || shared(words, verb) > 0) return true;
      const own = gold.some(
        (o) => o.steps.some((s) => c.steps.includes(s)) && shared(stems(o.technique ?? ""), verb) > 0,
      );
      return !own && takesOnly(convertedGraph, c.id, op.lines ?? []);
    };
    const candidates = converted.filter((c) => (step === undefined ? onLine(c) && isPrep(c) : c.steps.includes(step)));
    const place = ((peers.indexOf(op) + 0.5) / peers.length) * candidates.length;
    let best: { id: string; rank: number; distance: number } | undefined;
    for (const [i, candidate] of candidates.entries()) {
      const rank =
        2 * Math.min(1, shared(words, stems(candidate.technique ?? ""))) +
        Math.min(1, shared(words, stems(candidate.text)));
      const distance = Math.abs(i + 0.5 - place);
      if (best === undefined || rank > best.rank || (rank === best.rank && distance < best.distance)) {
        best = { id: candidate.id, rank, distance };
      }
    }
    if (best !== undefined) matches.set(op.id, best.id);
  }
  return matches;
}

/** Whether all the food that reaches a step, directly or through earlier steps, is from these ingredient lines. */
function takesOnly(graph: ScoredGraph, id: string, lines: readonly number[]): boolean {
  const before = new Set<string>();
  const queue = [id];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const edge of graph.edges) {
      if (edge.label !== "data" || edge.to !== at || before.has(edge.from)) continue;
      before.add(edge.from);
      queue.push(edge.from);
    }
  }
  const food = graph.ingredients.filter((i) => before.has(i.id));
  return food.length > 0 && food.every((i) => i.lines?.some((line) => lines.includes(line)) ?? false);
}

/** How many source steps only one of the two cites. */
function onlyOne(a: readonly number[], b: readonly number[]): number {
  return a.filter((s) => !b.includes(s)).length + b.filter((s) => !a.includes(s)).length;
}

/** Each gold ingredient goes to the converted one that shares the most words with it, preferring its step. */
function alignIngredients(gold: readonly ScoredNode[], converted: readonly ScoredNode[]): Map<string, string> {
  const matches = new Map<string, string>();
  for (const ingredient of gold) {
    const words = stems(ingredient.text);
    let best: { id: string; rank: number; extra: number } | undefined;
    for (const candidate of converted) {
      const theirs = stems(candidate.text);
      const overlap = shared(words, theirs);
      // Ties go to the closer match: fewer words and source steps that only one side has.
      const extra = words.size + theirs.size - 2 * overlap + onlyOne(ingredient.steps, candidate.steps);
      const sameStep = candidate.steps.some((step) => ingredient.steps.includes(step));
      const rank = 2 * overlap + (sameStep ? 1 : 0);
      if (overlap > 0 && (best === undefined || rank > best.rank || (rank === best.rank && extra < best.extra))) {
        best = { id: candidate.id, rank, extra };
      }
    }
    if (best !== undefined) matches.set(ingredient.id, best.id);
  }
  return matches;
}

/** Every "a comes before b" among `ids` that the edges imply, directly or through other nodes. */
function precedence(edges: readonly ScoredEdge[], ids: ReadonlySet<string>): Set<string> {
  const next = new Map<string, string[]>();
  for (const { from, to } of edges) next.set(from, [...(next.get(from) ?? []), to]);
  const pairs = new Set<string>();
  for (const start of ids) {
    const seen = new Set<string>();
    const queue = [...(next.get(start) ?? [])];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (id !== start && ids.has(id)) pairs.add(`${start} ${id}`);
      queue.push(...(next.get(id) ?? []));
    }
  }
  return pairs;
}

function count<T>(items: readonly T[], test: (item: T) => boolean): Count {
  return { hit: items.filter(test).length, total: items.length };
}

function amount(qty: string): { parsed: Quantity; base: string; unit: string } {
  const parsed = parseQuantity(qty);
  const base = [...quantityToBase(parsed)].map(([key, value]) => `${key}:${String(value.n)}/${String(value.d)}`);
  return { parsed, base: base.sort().join(" "), unit: parsed.terms.map((term) => term.unit ?? "").join(" ") };
}

/** Ranges and bounds have no single amount. Exclude them even when the lower endpoints match. */
function drawAmount(draw: Draw | undefined): string | undefined {
  if (draw?.qty === undefined) return undefined;
  const { parsed, base } = amount(draw.qty);
  return parsed.terms.every((t) => !t.hi && !t.bound && termToBase(t)) ? base : undefined;
}

function drawKey(ref: string, to: string): string {
  return `${ref} ${to}`;
}

/** Each labelled portion must go to the same step. One prediction cannot cover two merged destinations. */
function dividedAmounts(gold: ScoredGraph, converted: ScoredGraph, mappedId: (id: string) => string): Count {
  const mappedKey = ({ ref, to }: Draw) => {
    const node = nodeOfRef(ref);
    return drawKey(mappedId(node) + ref.slice(node.length), mappedId(to));
  };
  const labels: { key: string; base: string }[] = [];
  for (const draws of Map.groupBy(gold.draws ?? [], (d) => d.ref).values()) {
    const destinations = Map.groupBy(draws, (d) => d.to);
    if (destinations.size < 2) continue;
    for (const parts of destinations.values()) {
      const [draw] = parts;
      if (parts.length !== 1 || !draw) continue;
      const base = drawAmount(draw);
      if (base !== undefined) labels.push({ key: mappedKey(draw), base });
    }
  }
  // Even an unlabelled draw (such as the remainder) can merge with a measured one.
  const aligned = Map.groupBy(gold.draws ?? [], mappedKey);
  const predictions = Map.groupBy(converted.draws ?? [], (d) => drawKey(d.ref, d.to));
  return count(labels, ({ key, base }) => {
    const parts = predictions.get(key);
    return aligned.get(key)?.length === 1 && parts?.length === 1 && drawAmount(parts[0]) === base;
  });
}

function plausibleTimes(bundle: Bundle): Count {
  const steps = bundle.implementations.flatMap((impl) => impl.nodes.flatMap((n) => (n.kind === "op" ? [n] : [])));
  return count(steps, ({ time }) => {
    if (typeof time?.duration !== "string") return false;
    const seconds = quantityToBase(parseQuantity(time.duration)).get("time");
    if (seconds === undefined || seconds.n <= 0n) return false;
    const attention = typeof time.attention === "string" ? time.attention : time.attention.class;
    const limit = attention === "active" ? MAX_ACTIVE_SECONDS : MAX_SECONDS;
    return seconds.n <= limit * seconds.d;
  });
}

/** Scores one conversion against its gold graph. */
export function score(gold: ScoredGraph, bundle: Bundle): Score {
  const graph = bundleGraph(bundle);
  // A corpus's gold graph cites no ingredient lines: it has no step for the work on one, so that work is
  // bypassed, and it can't say what is optional.
  const handMade = gold.ops.some((op) => op.lines !== undefined);
  const converted = handMade
    ? graph
    : {
        ...graph,
        edges: withoutOps(
          graph.ops.filter((op) => op.steps.length === 0),
          graph.edges,
        ),
      };
  const ops = alignOps(gold, converted);
  const ingredients = alignIngredients(gold.ingredients, converted.ingredients);
  const to = (id: string): string | undefined => ops.get(id) ?? ingredients.get(id);
  const ingredientIds = new Set(gold.ingredients.map((i) => i.id));
  const convertedIngredientIds = new Set(converted.ingredients.map((i) => i.id));

  // Gold edges in the conversion's ids; an end with no match keeps a "?" name, which nothing converted has.
  const mappedId = (id: string) => to(id) ?? `?${id}`;
  const mapped = gold.edges.map((edge) => ({
    ...edge,
    fromGold: edge.from,
    from: mappedId(edge.from),
    to: mappedId(edge.to),
  }));
  const across = mapped.filter((edge) => edge.from !== edge.to);
  const hasEdge = (edges: readonly ScoredEdge[]) => {
    const keys = new Set(edges.map(edgeKey));
    return (e: ScoredEdge): boolean => keys.has(edgeKey(e));
  };
  const data = across.filter((e) => e.label === "data");
  const predictions = converted.edges.filter((e) => e.label === "data");
  const found = hasEdge(converted.edges);
  const correct = hasEdge(across);
  const recall = (test: (e: (typeof data)[number]) => boolean): Count => count(data.filter(test), found);

  const aligned = new Set(ops.values());
  const goldOrder = precedence(mapped, aligned);
  const convertedOrder = precedence(converted.edges, aligned);

  const pairs = gold.ingredients.map((ingredient) => ({
    gold: ingredient,
    converted: converted.ingredients.find((c) => c.id === ingredients.get(ingredient.id)),
  }));
  const withQty = pairs.filter((p) => p.gold.qty !== undefined);
  // With an equivalent, either amount may match: the one to buy can be an estimate, the source's own can't.
  const amounts = (node: ScoredNode | undefined) =>
    [node?.qty, node?.equivalent].flatMap((qty) => (qty === undefined ? [] : [amount(qty)]));
  const same = (p: (typeof withQty)[number], part: "base" | "unit"): boolean =>
    amounts(p.gold).some((a) => amounts(p.converted).some((b) => a[part] === b[part]));
  const orders = pairs.flatMap((p) => [
    { gold: p.gold.measured, converted: p.converted?.measured },
    { gold: p.gold.equivalentMeasured, converted: p.converted?.equivalentMeasured },
  ]);

  // One converted node may stand for several gold ones; it is right if any of them is optional.
  const goldNodes = handMade ? [...gold.ops.filter(isSaid), ...gold.ingredients] : [];
  const convertedNodes = handMade ? [...converted.ops.filter(isSaid), ...converted.ingredients] : [];
  const marked = new Set(convertedNodes.flatMap((n) => (n.optional === true ? [n.id] : [])));
  const goldMarked = goldNodes.filter((n) => n.optional === true);
  const matched = new Set(goldMarked.map((n) => to(n.id)));

  return {
    // A step the source doesn't say has nothing to align by, so it counts neither way.
    ops: count(gold.ops.filter(isSaid), (op) => ops.has(op.id)),
    ingredients: count(gold.ingredients, (i) => ingredients.has(i.id)),
    dataPrecision: count(predictions, correct),
    dataRecall: recall(() => true),
    directRecall: recall((e) => e.via === undefined),
    eqRecall: recall((e) => e.via === "eq"),
    partRecall: recall((e) => e.via === "part"),
    setRecall: recall((e) => e.via === "set"),
    ingredientEdgePrecision: count(
      predictions.filter((e) => convertedIngredientIds.has(e.from)),
      correct,
    ),
    ingredientEdgeRecall: recall((e) => ingredientIds.has(e.fromGold)),
    stepEdgePrecision: count(
      predictions.filter((e) => !convertedIngredientIds.has(e.from)),
      correct,
    ),
    stepEdgeRecall: recall((e) => !ingredientIds.has(e.fromGold)),
    afterPrecision: count(
      converted.edges.filter((e) => e.label === "after"),
      correct,
    ),
    afterRecall: count(
      across.filter((e) => e.label === "after"),
      found,
    ),
    orderPrecision: count([...convertedOrder], (pair) => goldOrder.has(pair)),
    orderRecall: count([...goldOrder], (pair) => convertedOrder.has(pair)),
    merged: mapped.length - across.length,
    quantity: count(withQty, (p) => same(p, "base")),
    unit: count(withQty, (p) => same(p, "unit")),
    measurementOrder: count(
      orders.filter((p) => p.gold !== undefined),
      (p) => p.gold === p.converted,
    ),
    dividedAmount: dividedAmounts(gold, converted, mappedId),
    product: count(
      pairs.filter((p) => p.gold.product !== undefined),
      (p) => p.converted?.product === p.gold.product,
    ),
    optionalPrecision: count([...marked], (id) => matched.has(id)),
    optionalRecall: count(goldMarked, (n) => marked.has(to(n.id) ?? "")),
    time: plausibleTimes(bundle),
  };
}

/** Adds scores up, count by count. */
export function total(scores: readonly Score[]): Score | undefined {
  const [first, ...others] = scores;
  return others.reduce((sum: Score | undefined, next) => {
    if (sum === undefined) return next;
    const add = (a: Count, b: Count): Count => ({ hit: a.hit + b.hit, total: a.total + b.total });
    return {
      ops: add(sum.ops, next.ops),
      ingredients: add(sum.ingredients, next.ingredients),
      dataPrecision: add(sum.dataPrecision, next.dataPrecision),
      dataRecall: add(sum.dataRecall, next.dataRecall),
      directRecall: add(sum.directRecall, next.directRecall),
      eqRecall: add(sum.eqRecall, next.eqRecall),
      partRecall: add(sum.partRecall, next.partRecall),
      setRecall: add(sum.setRecall, next.setRecall),
      ingredientEdgePrecision: add(sum.ingredientEdgePrecision, next.ingredientEdgePrecision),
      ingredientEdgeRecall: add(sum.ingredientEdgeRecall, next.ingredientEdgeRecall),
      stepEdgePrecision: add(sum.stepEdgePrecision, next.stepEdgePrecision),
      stepEdgeRecall: add(sum.stepEdgeRecall, next.stepEdgeRecall),
      afterPrecision: add(sum.afterPrecision, next.afterPrecision),
      afterRecall: add(sum.afterRecall, next.afterRecall),
      orderPrecision: add(sum.orderPrecision, next.orderPrecision),
      orderRecall: add(sum.orderRecall, next.orderRecall),
      merged: sum.merged + next.merged,
      quantity: add(sum.quantity, next.quantity),
      unit: add(sum.unit, next.unit),
      measurementOrder: add(sum.measurementOrder, next.measurementOrder),
      dividedAmount: add(sum.dividedAmount, next.dividedAmount),
      product: add(sum.product, next.product),
      optionalPrecision: add(sum.optionalPrecision, next.optionalPrecision),
      optionalRecall: add(sum.optionalRecall, next.optionalRecall),
      time: add(sum.time, next.time),
    };
  }, first);
}

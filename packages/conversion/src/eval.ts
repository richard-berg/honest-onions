// Scores a converted recipe graph against a gold one (ADR-006's eval harness, #53). The gold side is r-FG's
// projection (`flowGraph` in corpora) or a hand-converted bundle (`bundleGraph`). Graphs are compared as
// partial orders, never as one sequence: gold nodes are aligned to converted ones, several to one where the
// conversion's steps are coarser, and then edges and precedence are compared.
import {
  parseQuantity,
  quantityToBase,
  type Bundle,
  type Implementation,
  type InItem,
  type Node,
  type Quantity,
} from "@honestonions/recipe-schema";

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
  /** The cook may leave it out. */
  readonly optional?: boolean;
  /** The same amount measured another way: "2 tsp" of zest, beside the lemon to buy. */
  readonly equivalent?: string;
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
  readonly ingredientEdgeRecall: Count;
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

/** "node.port" or `{from}` to the node's id. */
function source(item: InItem): string {
  const ref = typeof item === "string" ? item : item.from;
  return ref.split(".")[0] ?? ref;
}

function inputs(node: Node): readonly InItem[] {
  return "in" in node ? (node.in ?? []) : [];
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
  return impl === undefined ? { ingredients: [], ops: [], edges: [] } : implementationGraph(impl);
}

function implementationGraph(impl: Implementation): ScoredGraph {
  const ops: ScoredNode[] = [];
  const ingredients: ScoredNode[] = [];
  const edges: ScoredEdge[] = [];
  for (const node of impl.nodes) {
    for (const item of inputs(node)) edges.push({ from: source(item), to: node.id, label: "data" });
    if (node.kind === "op") {
      for (const from of node.after ?? []) edges.push({ from, to: node.id, label: "after" });
      ops.push({
        id: node.id,
        technique: node.technique,
        text: `${node.technique} ${node.text}`,
        steps: cited(node, "step"),
        lines: cited(node, "ingredient"),
        ...(node.optional === true ? { optional: true } : {}),
      });
    } else if (node.kind !== "discard") {
      const qty = node.kind !== "choice" && typeof node.qty === "string" ? node.qty : undefined;
      const product = node.kind === "choice" ? undefined : node.product;
      ingredients.push({
        id: node.id,
        text: [node.id, product, "prep" in node ? node.prep : undefined].filter((w) => w !== undefined).join(" "),
        steps: cited(node, "step"),
        lines: cited(node, "ingredient"),
        ...(product === undefined ? {} : { product }),
        ...(qty === undefined ? {} : { qty }),
        ...(node.optional === true ? { optional: true } : {}),
        ...(node.kind === "input" && node.equivalent !== undefined ? { equivalent: node.equivalent.qty } : {}),
      });
    }
  }
  // An ingredient belongs to the steps that take it, directly or once prepped, as well as the ones it cites.
  const taken = withoutOps(
    ops.filter((op) => op.steps.length === 0),
    edges,
  );
  const opSteps = new Map(ops.map((op) => [op.id, op.steps]));
  return {
    ops,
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

function unique(edges: readonly ScoredEdge[]): ScoredEdge[] {
  return [...new Map(edges.map((e) => [`${e.from} ${e.to} ${e.label}`, e])).values()];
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
    const words = stems(`${ingredient.text} ${ingredient.product ?? ""}`);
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

  // Gold edges in the conversion's ids; an end with no match keeps a "?" name, which nothing converted has.
  const mapped = gold.edges.map((edge) => ({
    ...edge,
    fromGold: edge.from,
    from: to(edge.from) ?? `?${edge.from}`,
    to: to(edge.to) ?? `?${edge.to}`,
  }));
  const across = mapped.filter((edge) => edge.from !== edge.to);
  const key = (e: ScoredEdge): string => `${e.from} ${e.to}`;
  const convertedKeys = (label: ScoredEdge["label"]) =>
    new Set(converted.edges.filter((e) => e.label === label).map(key));
  const goldKeys = (label: ScoredEdge["label"]) => new Set(across.filter((e) => e.label === label).map(key));
  const data = across.filter((e) => e.label === "data");
  const found = (e: ScoredEdge): boolean => convertedKeys(e.label).has(key(e));
  const recall = (test: (e: (typeof data)[number]) => boolean): Count => count(data.filter(test), found);
  const precision = (label: ScoredEdge["label"]): Count =>
    count(
      converted.edges.filter((e) => e.label === label),
      (e) => goldKeys(label).has(key(e)),
    );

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
    dataPrecision: precision("data"),
    dataRecall: recall(() => true),
    directRecall: recall((e) => e.via === undefined),
    eqRecall: recall((e) => e.via === "eq"),
    partRecall: recall((e) => e.via === "part"),
    setRecall: recall((e) => e.via === "set"),
    ingredientEdgeRecall: recall((e) => ingredientIds.has(e.fromGold)),
    stepEdgeRecall: recall((e) => !ingredientIds.has(e.fromGold)),
    afterPrecision: precision("after"),
    afterRecall: count(
      across.filter((e) => e.label === "after"),
      found,
    ),
    orderPrecision: count([...convertedOrder], (pair) => goldOrder.has(pair)),
    orderRecall: count([...goldOrder], (pair) => convertedOrder.has(pair)),
    merged: mapped.length - across.length,
    quantity: count(withQty, (p) => same(p, "base")),
    unit: count(withQty, (p) => same(p, "unit")),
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
      ingredientEdgeRecall: add(sum.ingredientEdgeRecall, next.ingredientEdgeRecall),
      stepEdgeRecall: add(sum.stepEdgeRecall, next.stepEdgeRecall),
      afterPrecision: add(sum.afterPrecision, next.afterPrecision),
      afterRecall: add(sum.afterRecall, next.afterRecall),
      orderPrecision: add(sum.orderPrecision, next.orderPrecision),
      orderRecall: add(sum.orderRecall, next.orderRecall),
      merged: sum.merged + next.merged,
      quantity: add(sum.quantity, next.quantity),
      unit: add(sum.unit, next.unit),
      product: add(sum.product, next.product),
      optionalPrecision: add(sum.optionalPrecision, next.optionalPrecision),
      optionalRecall: add(sum.optionalRecall, next.optionalRecall),
      time: add(sum.time, next.time),
    };
  }, first);
}

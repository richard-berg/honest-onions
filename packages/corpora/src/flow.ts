// Projects a gold r-FG flow graph onto our recipe graph's vocabulary, for scoring conversions (ADR-002: r-FG is
// import-only, for evaluation). The label mapping and why: docs/research/conversion-spike.md.
import type { CorpusEntity, CorpusRecipe } from "./corpus.ts";

/** How a data edge depends on coreference: the food was named again, as a part, or as a member of a set. */
export type Coreference = "eq" | "part" | "set";

/** An op or an ingredient, as the source mentions it. */
export interface EvalNode {
  readonly id: string;
  readonly text: string;
  readonly step: number;
}

/** `data`: `to` consumes what `from` is or makes. `after`: `to` waits for `from` without consuming it. */
export interface EvalEdge {
  readonly from: string;
  readonly to: string;
  readonly label: "data" | "after";
  /** Set when the edge exists only through coreference: these are scored separately. */
  readonly via?: Coreference;
}

/** The part of a recipe graph two sources can be compared on. */
export interface EvalGraph {
  readonly ingredients: readonly EvalNode[];
  readonly ops: readonly EvalNode[];
  readonly edges: readonly EvalEdge[];
}

const COREFERENCE: ReadonlyMap<string, Coreference> = new Map([
  ["f-eq", "eq"],
  ["f-part-of", "part"],
  ["f-set", "set"],
  ["t-eq", "eq"],
  ["t-part-of", "part"],
]);
/** Labels under which an action consumes their source. */
const CONSUMES = new Set(["t", "d", "f-comp", "t-comp"]);
const ACTIONS = new Set(["Ac", "Ac2"]);

interface Source {
  readonly node: string;
  readonly via: Coreference | undefined;
}

/** Maps each action mention to the op it belongs to: a discontinuous (Ac2) or repeated (a-eq) mention joins one. */
function operations(recipe: CorpusRecipe, byId: ReadonlyMap<string, CorpusEntity>): Map<string, CorpusEntity> {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    const up = parent.get(id);
    return up === undefined ? id : root(up);
  };
  const actions = recipe.entities.filter((entity) => ACTIONS.has(entity.tag));
  for (const { from, to, label } of recipe.edges) {
    const [a, b] = [byId.get(from), byId.get(to)];
    if (a === undefined || b === undefined || !ACTIONS.has(a.tag) || !ACTIONS.has(b.tag)) continue;
    if (label !== "a-eq" && a.tag !== "Ac2" && b.tag !== "Ac2") continue;
    const [first, second] = [root(from), root(to)];
    if (first !== second) parent.set(second, first);
  }
  const lead = new Map<string, CorpusEntity>();
  // A plain Ac leads its group over an Ac2; otherwise the first mention does.
  for (const tag of ACTIONS) {
    for (const action of actions) {
      if (action.tag === tag && !lead.has(root(action.id))) lead.set(root(action.id), action);
    }
  }
  return new Map(
    actions.flatMap((action) => {
      const op = lead.get(root(action.id));
      return op === undefined ? [] : [[action.id, op] as const];
    }),
  );
}

/** One corpus recipe's gold graph in our vocabulary, ordered by the corpus's edges and mentions. */
export function flowGraph(recipe: CorpusRecipe): EvalGraph {
  const byId = new Map(recipe.entities.map((entity) => [entity.id, entity]));
  const opOf = operations(recipe, byId);

  /** What a mention stands for: an action's output, what a later mention refers to, or an ingredient. */
  const sources = (id: string, seen: ReadonlySet<string>): Source[] => {
    const op = opOf.get(id);
    if (op !== undefined) return [{ node: op.id, via: undefined }];
    const entity = byId.get(id);
    if (entity === undefined || seen.has(id)) return [];
    const referred = recipe.edges.flatMap((edge) => {
      const via = COREFERENCE.get(edge.label);
      const antecedent = byId.get(edge.from);
      // A tool stands for food only when it refers back to what an action left in it.
      if (edge.to !== id || via === undefined || antecedent === undefined) return [];
      if (entity.tag !== "F" && entity.tag !== "T") return [];
      return sources(edge.from, new Set([...seen, id])).map((source) => ({ node: source.node, via }));
    });
    if (referred.length > 0) return referred;
    return entity.tag === "F" ? [{ node: id, via: undefined }] : [];
  };

  const edges = new Map<string, EvalEdge>();
  const add = (from: string, to: string, label: EvalEdge["label"], via?: Coreference): void => {
    const key = `${from} ${to} ${label}`;
    const known = edges.get(key);
    // A direct annotation wins over the same edge reached through coreference.
    if (from === to || (known !== undefined && (known.via === undefined || via !== undefined))) return;
    edges.set(key, { from, to, label, ...(via === undefined ? {} : { via }) });
  };
  for (const { from, to, label } of recipe.edges) {
    const target = opOf.get(to);
    if (target === undefined) continue;
    const op = opOf.get(from);
    if (label === "v-tm") {
      // A food or state condition ("until golden") is the step's endpoint, not an edge.
      if (op !== undefined) add(op.id, target.id, "after");
    } else if (CONSUMES.has(label)) {
      for (const source of sources(from, new Set())) add(source.node, target.id, "data", source.via);
    }
  }

  const node = ({ id, text, step }: CorpusEntity): EvalNode => ({ id, text, step });
  const used = new Set([...edges.values()].map((edge) => edge.from));
  return {
    ingredients: recipe.entities.filter((e) => e.tag === "F" && used.has(e.id)).map(node),
    ops: recipe.entities.filter((e) => opOf.get(e.id) === e).map(node),
    edges: [...edges.values()],
  };
}

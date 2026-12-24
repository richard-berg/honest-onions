import { dependencies, nodeOfRef, refOf } from "@honestonions/engines/core";
import type { Node } from "@honestonions/recipe-schema";
import type { DraftEdge } from "./recipe-graph.tsx";

/** The ids a node draws its data from: its `in`, not its `after` or control edges. */
export function inputsOf(node: Node): string[] {
  return "in" in node && node.in !== undefined ? node.in.map((item) => nodeOfRef(refOf(item))) : [];
}

/**
 * The draft's edges: one per dependency it has a node for, in node order, without duplicates. In review, an edge
 * that carries the same food on or shares it is marked as identity: a data edge from a step, or from an ingredient
 * two or more nodes draw on.
 */
export function edgesOf(nodes: readonly Node[], identity: boolean): DraftEdge[] {
  const known = new Map(nodes.map((node) => [node.id, node]));
  const drawnBy = new Map<string, number>();
  for (const node of nodes) for (const from of new Set(inputsOf(node))) drawnBy.set(from, (drawnBy.get(from) ?? 0) + 1);
  const seen = new Set<string>();
  const edges: DraftEdge[] = [];
  for (const node of nodes) {
    const data = new Set(inputsOf(node));
    for (const from of dependencies(node)) {
      const key = `${from} ${node.id}`;
      if (!known.has(from) || seen.has(key)) continue;
      seen.add(key);
      const same = data.has(from) && (known.get(from)?.kind === "op" || (drawnBy.get(from) ?? 0) >= 2);
      edges.push(identity && same ? { from, to: node.id, identity: true } : { from, to: node.id });
    }
  }
  return edges;
}

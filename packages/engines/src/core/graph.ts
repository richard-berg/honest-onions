import type { Implementation, InItem, Node } from "@honestonions/recipe-schema";

export function refOf(item: InItem): string {
  return typeof item === "string" ? item : item.from;
}

/** "node.port" -> "node". */
export const nodeOfRef = (ref: string) => ref.split(".")[0]!;

export function dependencies(node: Node): string[] {
  const deps: string[] = [];
  if ("in" in node && node.in) deps.push(...node.in.map((i) => nodeOfRef(refOf(i))));
  if (node.kind === "op" && node.after) deps.push(...node.after);
  return deps;
}

/** Structural problems in one Implementation: dangling references, unknown slots and params, cycles. */
export function graphIssues(impl: Implementation): string[] {
  const issues: string[] = [];
  const at = (n: Node, msg: string) => issues.push(`${impl.id}/${n.id}: ${msg}`);
  const ids = new Map<string, Node>();
  for (const n of impl.nodes) {
    if (ids.has(n.id)) at(n, "duplicate node id");
    ids.set(n.id, n);
  }
  const slots = new Set(Object.keys(impl.equipment ?? {}));
  const params = impl.params;
  for (const n of impl.nodes) {
    for (const d of dependencies(n)) if (!ids.has(d)) at(n, `unknown input or 'after' ${JSON.stringify(d)}`);
    if (n.kind === "op") {
      for (const s of n.uses ?? []) if (!slots.has(s)) at(n, `unknown equipment slot ${JSON.stringify(s)}`);
      for (const k of Object.keys(n.when ?? {})) if (params[k]?.kind !== "state") at(n, `'when' on non-state param ${k}`);
    }
    if (n.kind === "use") {
      for (const [k, b] of Object.entries(n.bind ?? {})) {
        if (b.from && !ids.has(nodeOfRef(b.from))) at(n, `bind ${k} from unknown node ${b.from}`);
        if (!b.from && !b.product) at(n, `bind ${k} needs 'from' or 'product'`);
      }
    }
    if ((n.kind === "input" || n.kind === "use") && typeof n.qty === "string" && n.qty.startsWith("$")) {
      if (!params[n.qty.slice(1)]) at(n, `unknown param ${n.qty}`);
    }
    if (n.kind === "input" && n.open && n.qty) at(n, "open inputs take their quantity from the parent's bind");
  }
  for (const [port, out] of Object.entries(impl.outputs)) {
    if (!ids.has(nodeOfRef(out.from))) issues.push(`${impl.id}: output ${port} from unknown node ${out.from}`);
  }
  for (const p of impl.produces) if (!impl.outputs[p.port]) issues.push(`${impl.id}: produces port ${p.port} has no output`);
  if (impl.purchase) {
    const [only, ...rest] = impl.nodes;
    if (rest.length || only?.kind !== "input" || only.product !== impl.produces[0]!.product || impl.produces.length > 1) {
      issues.push(`${impl.id}: a purchase has exactly one node, an input of the Product it produces`);
    }
  }
  try {
    topoOrder(impl.nodes);
  } catch (e) {
    issues.push(`${impl.id}: ${(e as Error).message}`);
  }
  return issues;
}

/** Stable topological order (source order among ready nodes). Throws on cycles. */
export function topoOrder<T extends { id: string }>(nodes: readonly T[], deps: (n: T) => string[] = (n) => dependencies(n as unknown as Node)): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const done = new Set<string>();
  const order: T[] = [];
  while (order.length < nodes.length) {
    const next = nodes.find((n) => !done.has(n.id) && deps(n).every((d) => done.has(d) || !byId.has(d)));
    if (!next) throw new Error(`cycle among ${nodes.filter((n) => !done.has(n.id)).map((n) => n.id).join(", ")}`);
    done.add(next.id);
    order.push(next);
  }
  return order;
}

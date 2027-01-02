import { dependencies, nodeOfRef, refOf } from "@honestonions/engines/core";
import { Node, type Implementation, type OpNode, type UseNode, type Version } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import type { Schemas } from "../api/client.ts";

/** One finding from a draft's check: a recipe lint finding or an issue. */
export type Finding = Schemas["CheckedDraft"]["findings"][number];

/** A draft of `version` on top of the head it names: one parent, no meta, the format and lock as written. */
export function draftOn(version: Version, target: string): Version {
  return {
    format: version.format,
    implementation: version.implementation,
    parents: [target],
    lock: version.lock,
  };
}

/** A node's amount, for the kinds that carry one (`input` and `use`). */
export function amountOf(node: Node): string | undefined {
  return node.kind === "input" || node.kind === "use" ? node.qty : undefined;
}

/** The Product a node needs, for the kinds that need one (`input` and `use`). */
export function productOf(node: Node): string | undefined {
  return node.kind === "input" || node.kind === "use" ? node.product : undefined;
}

/** Whether the format takes that amount on that node: the node with the new amount passes `Node`. */
export function takesAmount(node: Node, qty: string): boolean {
  return Node.safeParse({ ...node, qty }).success;
}

/** The same Version with one step's words in place of the old ones. */
export function withStep(version: Version, id: string, text: string): Version {
  return editNode(version, id, (node) => (node.kind === "op" ? { ...node, text } : node));
}

/** The same Version with one ingredient's amount in place of the old one. */
export function withAmount(version: Version, id: string, qty: string): Version {
  return editNode(version, id, (node) => (node.kind === "input" || node.kind === "use" ? { ...node, qty } : node));
}

/** The same Version with one ingredient's Product in place of the old one. */
export function withProduct(version: Version, id: string, product: string): Version {
  return editNode(version, id, (node) => (node.kind === "input" || node.kind === "use" ? { ...node, product } : node));
}

const lexicon = loadLexicon();
const STAGED_STEP = "t-fqp67cexthu";

/** Use a Technique's current slug for short labels, or the author's own words for staged imports. */
export function actionOf(step: OpNode, text = step.text): string {
  const technique = lexicon.techniques.get(step.technique);
  return !technique || step.technique === STAGED_STEP ? text.trim() : technique.slug.replace(/[-_]+/gu, " ");
}

/** Prefer human-readable labels, falling back to a local node ID when the registry has no entry. */
export function labelOf(node: Node, names: Readonly<Record<string, string>>, words: (step: OpNode) => string): string {
  if (node.kind === "op") return words(node).trim() || actionOf(node, "") || node.id;
  if (node.kind === "input" || node.kind === "use") return names[node.product] ?? node.id;
  return node.id;
}

/** A free id for a new node: `base` while no node has it, else the first free `base-2`, `base-3`, … */
export function nextId(version: Version, base: string): string {
  const taken = new Set(version.implementation.nodes.map((node) => node.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The same Version with `node` added after the others. */
export function withNode(version: Version, node: Node): Version {
  return {
    ...version,
    implementation: { ...version.implementation, nodes: [...version.implementation.nodes, node] },
  };
}

/**
 * Add one new input to a step or discard. A refused connection returns the original draft so it leaves
 * undo untouched. L0 steps have only their fixed ordering.
 */
export function withEdge(version: Version, from: string, to: string): Version {
  const impl = version.implementation;
  if (impl.maturity === "L0" || from === to || !impl.nodes.some((node) => node.id === from)) return version;
  const target = impl.nodes.find((node) => node.id === to);
  if (!target || (target.kind !== "op" && target.kind !== "discard") || dependencies(target).includes(from))
    return version;

  const nodes = impl.nodes.map((node) => (node === target ? { ...target, in: [...(target.in ?? []), from] } : node));
  // Only a new last step takes over the output of the step it draws from.
  const carries = target.kind === "op" && !nodes.some((node) => node.id !== to && dependencies(node).includes(to));
  return {
    ...version,
    implementation: { ...impl, nodes, outputs: carries ? outputsMoved(impl.outputs, from, to) : impl.outputs },
  };
}

/** The same Version without the edge from `from` to `to`: its input, its `bind`, its ordering, and its `start-when` edge. */
export function withoutEdge(version: Version, from: string, to: string): Version {
  return editNode(version, to, (node) => withoutReferences(node, from, "edge"));
}

/**
 * The same Version without `id`: every input, ordering, control edge, `bind` entry, and lock entry that named it,
 * and every output that drew from it moved to the last step among its inputs. On an L0 import, the next
 * step takes the deleted step's place in the ordered chain.
 */
export function withoutNode(version: Version, id: string): Version {
  const impl = version.implementation;
  const gone = impl.nodes.find((node) => node.id === id);
  const next = lastInputOp(impl.nodes, gone);
  const previous = impl.maturity === "L0" && gone?.kind === "op" ? gone.after?.[0] : undefined;
  const nodes = impl.nodes
    .filter((node) => node.id !== id)
    .map((node) => {
      const unlinked = withoutReferences(node, id, "node");
      if (previous !== undefined && node.kind === "op" && node.after?.[0] === id) {
        return { ...unlinked, after: [previous] };
      }
      return unlinked;
    });
  const outputs = next === undefined ? impl.outputs : outputsMoved(impl.outputs, id, next);
  const lock = Object.fromEntries(
    Object.entries(version.lock).filter(([key]) => key !== id && !key.startsWith(`${id}:`)),
  );
  return { ...version, implementation: { ...impl, nodes, outputs }, lock };
}

/** Whether a finding is about that node: `impl/node`, or `impl/node.port` for one of its ports. */
export function findingAt(finding: Finding, impl: string, id: string): boolean {
  const prefix = `${impl}/${id}`;
  return finding.at === prefix || finding.at.startsWith(`${prefix}.`);
}

/** The same node without the inputs `id` feeds; an `in` list stays, even empty. */
function withoutInput(node: Node, id: string): Node {
  if ((node.kind !== "op" && node.kind !== "discard") || node.in === undefined) return node;
  return { ...node, in: node.in.filter((item) => nodeOfRef(refOf(item)) !== id) };
}

/** The same op without `id` in its `after`; the array goes when it empties. */
function withoutAfter(node: OpNode, id: string): OpNode {
  if (node.after === undefined) return node;
  const after = node.after.filter((dep) => dep !== id);
  if (after.length > 0) return { ...node, after };
  const { after: _dropped, ...rest } = node;
  return rest;
}

/** The same node without its `bind` entries drawing from `id`, on a use or on a choice's options. */
function withoutBinding(node: Node, id: string): Node {
  if (node.kind === "use") return node.bind === undefined ? node : { ...node, bind: withoutBinds(node.bind, id) };
  if (node.kind !== "choice") return node;
  return {
    ...node,
    options: Object.fromEntries(
      Object.entries(node.options).map(([name, option]) => [
        name,
        "bind" in option && option.bind !== undefined ? { ...option, bind: withoutBinds(option.bind, id) } : option,
      ]),
    ),
  };
}

/** The same binds without the entries whose `from` is `id`. */
function withoutBinds(bind: NonNullable<UseNode["bind"]>, id: string): NonNullable<UseNode["bind"]> {
  return Object.fromEntries(
    Object.entries(bind).filter(([, entry]) => entry.from === undefined || nodeOfRef(entry.from) !== id),
  );
}

/** Removing a dependency leaves peers synchronized. Removing the node also drops links to it as a peer. */
function withoutReferences(node: Node, id: string, remove: "edge" | "node"): Node {
  const unlinked = withoutBinding(withoutInput(node, id), id);
  if (unlinked.kind !== "op") return unlinked;
  const op = withoutAfter(unlinked, id);
  if (!op.control) return op;
  const control = op.control.filter((edge) =>
    edge.type === "start-when" ? edge.from !== id : remove === "edge" || edge.with !== id,
  );
  if (control.length > 0) return { ...op, control };
  const { control: _dropped, ...rest } = op;
  return rest;
}

/** The last input reference supplied by an `op`, including its port when named. */
function lastInputOp(nodes: readonly Node[], gone: Node | undefined): string | undefined {
  if (gone === undefined || (gone.kind !== "op" && gone.kind !== "discard")) return undefined;
  return gone.in?.map(refOf).findLast((ref) => {
    const id = nodeOfRef(ref);
    return nodes.some((node) => node.id === id && node.kind === "op");
  });
}

/** The outputs that drew from `from` drawing from `to` instead. */
function outputsMoved(outputs: Implementation["outputs"], from: string, to: string): Implementation["outputs"] {
  return Object.fromEntries(
    Object.entries(outputs).map(([port, out]) => [port, nodeOfRef(out.from) === from ? { ...out, from: to } : out]),
  );
}

/** Mark exactly one draw, even when a port is drawn twice. */
export function withTiming(version: Version, id: string, index: number) {
  return editNode(version, id, (n) => {
    if (n.kind !== "op" || !n.in || !n.in[index]) return n;
    return {
      ...n,
      in: n.in.map((draw, i) => {
        const { timing: _, ...edge } = typeof draw === "string" ? { from: draw } : draw;
        return i === index ? { ...edge, timing: true as const } : edge;
      }),
    };
  });
}

/** The same Version with one node changed by `change`, in the same place. */
function editNode(version: Version, id: string, change: (node: Node) => Node): Version {
  return {
    ...version,
    implementation: {
      ...version.implementation,
      nodes: version.implementation.nodes.map((node) => (node.id === id ? change(node) : node)),
    },
  };
}

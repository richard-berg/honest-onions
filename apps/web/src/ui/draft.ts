import { dependencies, nodeOfRef, refOf } from "@honestonions/engines/core";
import {
  Node,
  type ControlEdge,
  type Implementation,
  type OpNode,
  type UseNode,
  type Version,
} from "@honestonions/recipe-schema";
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

/** The words a node is drawn and listed under: a step's text (its id when empty), an ingredient's Product, else the id. */
export function labelOf(node: Node): string {
  if (node.kind === "op") return node.text === "" ? node.id : node.text;
  if (node.kind === "input" || node.kind === "use") return node.product;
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

/** Whether `to` can take `from` as an input: a step or a discard, not itself, and not a dependency already. */
export function canConnect(version: Version, from: string, to: string): boolean {
  const nodes = version.implementation.nodes;
  const target = nodes.find((node) => node.id === to);
  if (from === to || target === undefined || !nodes.some((node) => node.id === from)) return false;
  if (target.kind !== "op" && target.kind !== "discard") return false;
  return !dependencies(target).includes(from);
}

/**
 * The same Version with `from` feeding `to`, and, when nothing else depends on `to` yet, the output that drew
 * from `from` drawing from the new step instead.
 */
export function withEdge(version: Version, from: string, to: string): Version {
  const impl = version.implementation;
  const nodes = impl.nodes.map((node) => (node.id === to ? withInput(node, from) : node));
  const target = nodes.find((node) => node.id === to);
  const carries = target?.kind === "op" && !nodes.some((node) => node.id !== to && dependencies(node).includes(to));
  return {
    ...version,
    implementation: { ...impl, nodes, outputs: carries ? outputsMoved(impl.outputs, from, to) : impl.outputs },
  };
}

/** The same Version without the edge from `from` to `to`: its input, its `bind`, its ordering, and its `start-when` edge. */
export function withoutEdge(version: Version, from: string, to: string): Version {
  return editNode(version, to, (node) => {
    const unlinked = withoutBinding(withoutInput(node, from), from);
    if (unlinked.kind !== "op") return unlinked;
    return withoutStart(withoutAfter(unlinked, from), from);
  });
}

/**
 * The same Version without `id`: every input, ordering, control edge, `bind` entry, and lock entry that named it,
 * and every output that drew from it moved to the last step among its inputs.
 */
export function withoutNode(version: Version, id: string): Version {
  const impl = version.implementation;
  const gone = impl.nodes.find((node) => node.id === id);
  const next = lastInputOp(impl.nodes, gone);
  const nodes = impl.nodes.filter((node) => node.id !== id).map((node) => withoutReferences(node, id));
  const outputs = Object.fromEntries(
    Object.entries(impl.outputs).map(([port, out]) => [
      port,
      next !== undefined && nodeOfRef(out.from) === id ? { ...out, from: next } : out,
    ]),
  );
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

/** The same node with `id` added to its inputs; other kinds take none. */
function withInput(node: Node, id: string): Node {
  if (node.kind === "op") return { ...node, in: [...(node.in ?? []), id] };
  if (node.kind === "discard") return { ...node, in: [...node.in, id] };
  return node;
}

/** The same node without the inputs `id` feeds; an `in` list stays, even empty. */
function withoutInput(node: Node, id: string): Node {
  if (node.kind === "op" && node.in !== undefined) {
    return { ...node, in: node.in.filter((item) => nodeOfRef(refOf(item)) !== id) };
  }
  if (node.kind === "discard") return { ...node, in: node.in.filter((item) => nodeOfRef(refOf(item)) !== id) };
  return node;
}

/** The same op without `id` in its `after`; the array goes when it empties. */
function withoutAfter(node: OpNode, id: string): OpNode {
  if (node.after === undefined) return node;
  const after = node.after.filter((dep) => dep !== id);
  if (after.length > 0) return { ...node, after };
  const { after: _dropped, ...rest } = node;
  return rest;
}

/** The same op without its `start-when` edge from `id`; the array goes when it empties. */
function withoutStart(node: OpNode, id: string): OpNode {
  return withoutControl(node, (edge) => edge.type === "start-when" && edge.from === id);
}

/** The same op without the control edges `drop` picks out; the array goes when it empties. */
function withoutControl(node: OpNode, drop: (edge: ControlEdge) => boolean): OpNode {
  if (node.control === undefined) return node;
  const control = node.control.filter((edge) => !drop(edge));
  if (control.length > 0) return { ...node, control };
  const { control: _dropped, ...rest } = node;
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

/** The same node with every edge and `bind` entry that named `id` dropped. */
function withoutReferences(node: Node, id: string): Node {
  const unlinked = withoutBinding(withoutInput(node, id), id);
  if (unlinked.kind !== "op") return unlinked;
  return withoutControl(withoutAfter(unlinked, id), (edge) =>
    edge.type === "start-when" ? edge.from === id : edge.with === id,
  );
}

/** The last `op` among a node's inputs, for the output that drew from the node being deleted. */
function lastInputOp(nodes: readonly Node[], gone: Node | undefined): string | undefined {
  if (gone === undefined || (gone.kind !== "op" && gone.kind !== "discard")) return undefined;
  return (gone.in ?? [])
    .map((item) => nodeOfRef(refOf(item)))
    .filter((id) => nodes.some((node) => node.id === id && node.kind === "op"))
    .at(-1);
}

/** The outputs that drew from `from` drawing from `to` instead. */
function outputsMoved(outputs: Implementation["outputs"], from: string, to: string): Implementation["outputs"] {
  return Object.fromEntries(
    Object.entries(outputs).map(([port, out]) => [port, nodeOfRef(out.from) === from ? { ...out, from: to } : out]),
  );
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

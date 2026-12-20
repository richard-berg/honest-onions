import { Node, type Version } from "@honestonions/recipe-schema";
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

/** Whether a finding is about that node: `impl/node`, or `impl/node.port` for one of its ports. */
export function findingAt(finding: Finding, impl: string, id: string): boolean {
  const prefix = `${impl}/${id}`;
  return finding.at === prefix || finding.at.startsWith(`${prefix}.`);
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

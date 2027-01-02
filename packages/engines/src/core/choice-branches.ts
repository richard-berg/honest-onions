import type { ChoiceNode, Implementation } from "@honestonions/recipe-schema";

/** Private nodes retain their IDs for parent overrides, extraction and exact child Locks.
 * @experimental
 */
export function branchOwners(impl: Implementation) {
  const owners = new Map<string, { choice: ChoiceNode; key: string; scope: string }>();
  for (const choice of impl.nodes) {
    if (choice.kind !== "choice") continue;
    for (const [key, option] of Object.entries(choice.options)) {
      if ("inline" in option)
        for (const id of option.inline) owners.set(id, { choice, key, scope: choice.id + ":" + key });
    }
  }
  return owners;
}

/** Named child outputs required before selection, including inactive alternatives.
 * @experimental
 */
export function requiredPorts(impl: Implementation) {
  const ports = new Map<string, Set<string>>();
  function requirePort(ref: string) {
    const [node, port] = ref.split(".");
    if (!node || !port) return;
    const names = ports.get(node) ?? new Set<string>();
    names.add(port);
    ports.set(node, names);
  }
  for (const node of impl.nodes) {
    if (node.kind === "choice") {
      for (const option of Object.values(node.options)) {
        if ("inline" in option && typeof option.result === "string") requirePort(option.result);
      }
    } else if (node.kind === "op") {
      for (const edge of node.in ?? []) if (typeof edge !== "string" && edge.timing) requirePort(edge.from);
    }
  }
  return ports;
}

/** Purchases have no child outputs. A recipe must expose every requested port.
 * @experimental
 */
export function missingPorts(ports: ReadonlySet<string> | undefined, child?: Implementation) {
  return [...(ports ?? [])]
    .filter((port) => !child || !Object.hasOwn(child.outputs, port))
    .map((port) => "unknown output port " + port);
}

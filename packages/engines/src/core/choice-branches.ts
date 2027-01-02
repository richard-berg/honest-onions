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

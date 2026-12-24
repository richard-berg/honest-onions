import { FORMAT, type Version, implementationId, versionId } from "@honestonions/recipe-schema";
import { type Library, usesIn } from "./library.ts";
import { compareCodeUnits } from "./order.ts";

/**
 * A recipe's Lock: for each use pinned to a recipe, the Version that `heads` (Implementation id → Version id)
 * names for it. A use with no head is an issue and gets no entry.
 * @experimental
 */
export function lockFor(
  impl: Version["implementation"],
  heads: ReadonlyMap<string, string>,
): { lock: Record<string, string>; issues: string[] } {
  const lock: Record<string, string> = {};
  const issues: string[] = [];
  for (const { at, use } of usesIn(impl)) {
    if (!("implementation" in use.select)) continue;
    const head = heads.get(use.select.implementation);
    if (head === undefined) issues.push(`${impl.id}/${at}: no Version of ${use.select.implementation} to lock`);
    else lock[at] = head;
  }
  return { lock, issues };
}

/**
 * Invariant 2: every recipe-pinned use and option is locked to a known Version of the recipe it pins, and the
 * Lock holds nothing else. `versions` is keyed by Version id. Checks this Version's Lock, not its children's.
 * @experimental
 */
export function lockIssues(version: Version, versions: ReadonlyMap<string, Version>): string[] {
  const impl = version.implementation;
  const issues: string[] = [];
  const pinned = new Set<string>();
  for (const { at, use } of usesIn(impl)) {
    if (!("implementation" in use.select)) continue;
    pinned.add(at);
    const where = `${impl.id}/${at}`;
    const id = Object.hasOwn(version.lock, at) ? version.lock[at] : undefined;
    if (id === undefined) {
      issues.push(`${where}: not in the Lock`);
      continue;
    }
    const child = versions.get(id);
    if (!child) {
      issues.push(`${where}: locked to unknown Version ${id}`);
      continue;
    }
    if (child.implementation.id !== use.select.implementation) {
      issues.push(`${where}: locked to a Version of ${child.implementation.id}, not ${use.select.implementation}`);
    } else if (use.select.version && use.select.version !== implementationId(child.format, child.implementation)) {
      issues.push(`${where}: the locked Version isn't the pinned ${use.select.version}`);
    }
  }
  for (const at of Object.keys(version.lock).sort(compareCodeUnits)) {
    if (!pinned.has(at)) issues.push(`${impl.id}/${at}: in the Lock, but no use pins a recipe there`);
  }
  return issues;
}

/**
 * Wraps a library's bare recipes (fixtures) into first Versions, children before the recipes that use them.
 * A recipe gets no Version if a dependency is unknown, circular, or doesn't match its pin.
 * @experimental
 */
export function wrapLibrary(lib: Library): {
  /** Implementation id → its Version and that Version's id. */
  versions: ReadonlyMap<string, { id: string; version: Version }>;
  issues: string[];
} {
  const versions = new Map<string, { id: string; version: Version }>();
  const versionsById = new Map<string, Version>();
  const heads = new Map<string, string>();
  const issues: string[] = [];
  const visited = new Set<string>();
  const visit = (implId: string) => {
    const impl = lib.implementations.get(implId);
    if (!impl || visited.has(implId)) return;
    visited.add(implId);
    for (const { use } of usesIn(impl)) {
      if ("implementation" in use.select) visit(use.select.implementation);
    }
    const locked = lockFor(impl, heads);
    issues.push(...locked.issues);
    if (locked.issues.length) return;
    const version: Version = {
      format: lib.formats.get(implId) ?? FORMAT,
      implementation: impl,
      parents: [],
      lock: locked.lock,
    };
    const problems = lockIssues(version, versionsById);
    issues.push(...problems);
    if (problems.length) return;
    const id = versionId(version);
    versionsById.set(id, version);
    heads.set(implId, id);
    versions.set(implId, { id, version });
  };
  for (const id of [...lib.implementations.keys()].sort(compareCodeUnits)) visit(id);
  return { versions, issues };
}

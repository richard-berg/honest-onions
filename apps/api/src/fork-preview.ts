import { schema, withNamespace } from "@honestonions/db";
import { compareCodeUnits, lineageBetween, interfaceDiff, lockedParentUses } from "@honestonions/engines/core";
import { Version } from "@honestonions/recipe-schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ForkLineage } from "./forks.ts";
import { lineagePath } from "./lineage-path.ts";
import { getVersion, listRefs } from "./objects.ts";
import { loadRecipe, type LoadedRecipe } from "./recipes.ts";
import { closureOf } from "./sync.ts";

/** History edges are parents only. A locked child is never a merge base. */
async function historyOf(db: NodePgDatabase, namespaceId: string) {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({
        id: schema.objects.id,
        parents: sql<unknown>`${schema.objects.body} -> 'parents'`,
      })
      .from(schema.objects)
      .where(eq(schema.objects.namespaceId, namespaceId)),
  );
  const parents = new Map(rows.map((row) => [row.id, Version.shape.parents.parse(row.parents)]));
  const ancestors = (id: string) => new Set(closureOf(parents, [id]));
  return { parents, ancestors };
}

/** Compare an exact candidate against the receiving head, including visible affected uses. */
export async function compareCandidate(
  db: NodePgDatabase,
  namespaceId: string,
  local: LoadedRecipe,
  incoming: LoadedRecipe,
) {
  if (local.issues.length || incoming.issues.length) return undefined;
  const compatibility = interfaceDiff(
    { lib: local.library, id: local.root },
    { lib: incoming.library, id: incoming.root },
    { requireResolved: true },
  );
  if (!compatibility) return undefined;

  const visible = new Map<string, Version>();
  if (compatibility.compatibility === "breaking") {
    for (const { ref, version } of await listRefs(db, namespaceId)) {
      if (!ref.name.startsWith("draft/")) visible.set(ref.target, version);
    }
  }
  const uses = lockedParentUses(
    [...visible.values()],
    { version: local.version, lib: local.library },
    { version: incoming.version, lib: incoming.library },
  );
  return {
    compatibility,
    uses: uses.map(({ oldPort, newPort, ...use }) => ({
      ...use,
      ...(oldPort === undefined ? {} : { oldPort }),
      ...(newPort === undefined ? {} : { newPort }),
    })),
  };
}

/**
 * Read the two heads with their own Locks. Undefined means the fork no longer supports
 * this comparison. Null means its history already contains this upstream Version.
 */
export async function previewFork(db: NodePgDatabase, namespaceId: string, origin: ForkLineage) {
  const { fork, upstream } = origin;
  const { parents, ancestors } = await historyOf(db, namespaceId);
  const ours = ancestors(fork.target);
  const theirs = ancestors(upstream.target);
  if (!ours.has(origin.base) || !theirs.has(origin.base)) return undefined;
  if (ours.has(upstream.target)) return null;

  // A common ancestor is nearest if it is not the parent of another common ancestor.
  const common = [...ours].filter((id) => theirs.has(id));
  const nearest = new Set(common);
  for (const id of common) for (const parent of parents.get(id) ?? []) nearest.delete(parent);
  const [baseId] = [...nearest].sort(compareCodeUnits);
  if (!baseId) return undefined;
  const [base, local, incoming] = await Promise.all([
    getVersion(db, namespaceId, baseId),
    loadRecipe(db, namespaceId, fork.target),
    loadRecipe(db, namespaceId, upstream.target),
  ]);
  if (!base || !local || !incoming || local.issues.length || incoming.issues.length) return undefined;

  const comparison = await compareCandidate(db, namespaceId, local, incoming);
  if (!comparison) return undefined;
  const before = ancestors(baseId);
  const firstParent = (id: string) => parents.get(id)?.[0];
  const localPath = lineagePath(fork.target, before, firstParent);
  const incomingPath = lineagePath(upstream.target, before, firstParent);
  const pathIds = new Set([...localPath, ...incomingPath]);
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({
        id: schema.objects.id,
        lineage: sql<unknown>`${schema.objects.body} -> 'lineage'`,
        nodes: sql<string[]>`jsonb_path_query_array(${schema.objects.body}, '$.implementation.nodes[*].id')`,
      })
      .from(schema.objects)
      .where(and(eq(schema.objects.namespaceId, namespaceId), inArray(schema.objects.id, [...pathIds]))),
  );
  const steps = new Map(
    rows.map((row) => [
      row.id,
      {
        records: Version.shape.lineage.parse(row.lineage ?? undefined) ?? [],
        nodes: new Set(row.nodes),
      },
    ]),
  );
  if (steps.size !== pathIds.size) return undefined;
  const lineage = (path: string[], version: Version) =>
    lineageBetween(
      base,
      version,
      path.map((id) => steps.get(id)).filter((step) => step !== undefined),
    ).map((record) => ({ ...record, from: [...record.from], to: [...record.to] }));
  const descendants: { newer: string; older: string }[] = [];
  // Return only pairs safe for automatic selection. History alone cannot prove compatibility.
  const compared = new Set<string>();
  async function compareUpgrade(older: string, newer: string) {
    const key = older + "/" + newer;
    if (compared.has(key)) return;
    compared.add(key);
    const [a, b] = await Promise.all([loadRecipe(db, namespaceId, older), loadRecipe(db, namespaceId, newer)]);
    if (!a || !b || a.issues.length || b.issues.length || a.version.implementation.id !== b.version.implementation.id)
      return;
    const diff = interfaceDiff(
      { lib: a.library, id: a.root },
      { lib: b.library, id: b.root },
      { requireResolved: true },
    );
    if (diff?.compatibility === "compatible") descendants.push({ newer, older });
  }
  for (const [at, left] of Object.entries(local.version.lock)) {
    const right = incoming.version.lock[at];
    if (!right || left === right) continue;
    if (ancestors(left).has(right)) await compareUpgrade(right, left);
    else if (ancestors(right).has(left)) await compareUpgrade(left, right);
  }
  return {
    base,
    local: local.version,
    upstream: incoming.version,
    lineage: { ours: lineage(localPath, local.version), theirs: lineage(incomingPath, incoming.version) },
    descendants,
    ...comparison,
  };
}

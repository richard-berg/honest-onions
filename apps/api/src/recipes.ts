// A stored recipe as the engines need it: the Version, every Version its Lock names, and the household's
// Products, built into one `Library`. Reads run inside `withNamespace`, and a ref's head is never followed.
import { schema, withNamespace } from "@honestonions/db";
import { type Library, buildLibrary, compareCodeUnits, lockIssues } from "@honestonions/engines/core";
import { DRAFT_FORMAT, Product, type Bundle, type Version } from "@honestonions/recipe-schema";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { getVersion } from "./objects.ts";

/** One stored Version with everything the engines need to expand it. */
export interface LoadedRecipe {
  /** From `buildLibrary`: the loaded Versions' recipes and the household's Products. */
  library: Library;
  /** The Version's implementation id: the root `expand` starts from. */
  root: string;
  /** The Version the household holds under `versionId`. */
  version: Version;
  /** The library's issues, then `lockIssues()` for each loaded Version. */
  issues: readonly string[];
}

/**
 * The household's Library for one stored Version: the Version, breadth-first every Version its Lock names,
 * and the household's Products. Never a sub-recipe's ref head. `undefined` when the household doesn't hold
 * `versionId`.
 */
export async function loadRecipe(
  db: NodePgDatabase,
  namespaceId: string,
  versionId: string,
): Promise<LoadedRecipe | undefined> {
  const root = await getVersion(db, namespaceId, versionId);
  if (root === undefined) return undefined;

  // Every Version reached, by id; `queue` is the breadth-first order they were reached in. A Lock may name a
  // Version of a Recipe another Version already loaded, so the first one reached is the one the library keeps.
  const versions = new Map<string, Version>([[versionId, root]]);
  const queue: Version[] = [root];
  const keptVersions: Version[] = [root];
  const kept = new Map<string, string>([[root.implementation.id, versionId]]);
  const duplicateIssues: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (current === undefined) continue;
    for (const at of Object.keys(current.lock).sort(compareCodeUnits)) {
      const lockedId = current.lock[at];
      if (lockedId === undefined || versions.has(lockedId)) continue;
      const locked = await getVersion(db, namespaceId, lockedId);
      // A Version the household doesn't hold stays out of the library; `lockIssues()` reports it.
      if (locked === undefined) continue;
      versions.set(lockedId, locked);
      queue.push(locked);
      const held = kept.get(locked.implementation.id);
      if (held === undefined) {
        kept.set(locked.implementation.id, lockedId);
        keptVersions.push(locked);
      } else if (held !== lockedId) {
        duplicateIssues.push(`${locked.implementation.id}: locked at two Versions; using ${held}`);
      }
    }
  }

  // The household's Products, as one bundle: the engines read them for names, conversions, and subtypes.
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ body: schema.products.body })
      .from(schema.products)
      .where(eq(schema.products.namespaceId, namespaceId))
      .orderBy(sql`${schema.products.id} collate "C"`),
  );
  const bundles: Bundle[] = [
    { format: DRAFT_FORMAT, products: rows.map((row) => Product.parse(row.body)), implementations: [] },
    ...keptVersions.map((version) => ({
      format: version.format,
      products: [],
      implementations: [version.implementation],
    })),
  ];

  const library = buildLibrary(bundles);
  const lock = [...versions.values()].flatMap((version) => lockIssues(version, versions));
  return {
    library,
    root: root.implementation.id,
    version: root,
    issues: [...library.issues, ...duplicateIssues, ...lock],
  };
}

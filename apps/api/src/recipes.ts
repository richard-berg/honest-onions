// The Library the engines see for one Version, stored or a draft: the Version, every Version its Lock names and
// theirs (never a ref's head), and the household's Products. Reads only; every query runs inside `withNamespace`.
import { schema, withNamespace } from "@honestonions/db";
import { type Library, buildLibrary, compareCodeUnits, lockIssues } from "@honestonions/engines/core";
import { type Bundle, DRAFT_FORMAT, Product, type Version, versionId } from "@honestonions/recipe-schema";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { getVersion } from "./objects.ts";

/** A stored Version with everything the engines need to expand it: its locked sub-recipes and the Products. */
export interface LoadedRecipe {
  /** The household's Products and every loaded Version's recipe. */
  library: Library;
  /** The root Version's Implementation id. */
  root: string;
  version: Version;
  /** `library`'s issues, then one Implementation's Version locked twice, then `lockIssues()` for each loaded Version. */
  issues: readonly string[];
}

/**
 * Loads `versionId`, then breadth-first every Version its Lock names and theirs, plus every row of the
 * household's `products`; `undefined` when the household doesn't hold the Version.
 */
export async function loadRecipe(
  db: NodePgDatabase,
  namespaceId: string,
  versionId: string,
): Promise<LoadedRecipe | undefined> {
  const version = await getVersion(db, namespaceId, versionId);
  if (version === undefined) return undefined;
  return loadLibrary(db, namespaceId, version, versionId);
}

/**
 * The same Library for `version`, which need not be stored (a draft): its Lock's Versions come from the
 * household's objects and its Products from the household's rows.
 */
export async function loadDraft(db: NodePgDatabase, namespaceId: string, version: Version): Promise<LoadedRecipe> {
  return loadLibrary(db, namespaceId, version, versionId(version));
}

/**
 * Builds the Library around one root Version: breadth-first every Version its Lock names and theirs, never a
 * ref's head, plus every row of the household's `products`.
 */
async function loadLibrary(
  db: NodePgDatabase,
  namespaceId: string,
  version: Version,
  rootId: string,
): Promise<LoadedRecipe> {
  // Every loaded Version, keyed by id: `lockIssues` needs the children to check the locks against.
  const versions = new Map<string, Version>([[rootId, version]]);
  // The one Version of each Implementation id the library gets: the first one loaded.
  const kept = new Map<string, { id: string; version: Version }>([
    [version.implementation.id, { id: rootId, version }],
  ]);
  const clashes: string[] = [];
  const pending: Version[] = [version];
  for (let i = 0; i < pending.length; i++) {
    const parent = pending[i];
    if (parent === undefined) continue;
    for (const at of Object.keys(parent.lock).sort(compareCodeUnits)) {
      const id = parent.lock[at];
      if (id === undefined || versions.has(id)) continue;
      const child = await getVersion(db, namespaceId, id);
      // A locked Version the household doesn't hold gets no bundle: `lockIssues` names it.
      if (child === undefined) continue;
      versions.set(id, child);
      pending.push(child);
      const first = kept.get(child.implementation.id);
      if (first === undefined) kept.set(child.implementation.id, { id, version: child });
      else if (first.id !== id) clashes.push(`${child.implementation.id}: locked at two Versions; using ${first.id}`);
    }
  }

  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx.select({ body: schema.products.body }).from(schema.products).where(eq(schema.products.namespaceId, namespaceId)),
  );
  const bundles: Bundle[] = [...kept.values()].map(({ version: held }) => ({
    format: held.format,
    implementations: [held.implementation],
  }));
  bundles.push({
    format: DRAFT_FORMAT,
    products: rows.map((row) => Product.parse(row.body)),
    implementations: [],
  });

  const library = buildLibrary(bundles);
  const lockProblems = [...versions.values()].flatMap((held) => lockIssues(held, versions));
  return {
    library,
    root: version.implementation.id,
    version,
    issues: [...library.issues, ...clashes, ...lockProblems],
  };
}

// The import jobs: a Paprika archive, and one web page's schema.org Recipe. Each stores its recipes as first
// Versions, their Products, and their private source text. Every read and write runs inside `withNamespace`, so
// row-level security admits only the import's own household. The routes are in routes/; the worker that runs
// these is in main.ts.
import {
  ArchiveTooLargeError,
  findRecipes,
  fromPaprika,
  fromSchemaOrg,
  idStemOf,
  jsonLdBlocks,
  nameOf,
  nextFree,
} from "@honestonions/converters";
import { schema, tasks, withNamespace } from "@honestonions/db";
import type { runDueJobs } from "@honestonions/db";
import { versionId } from "@honestonions/recipe-schema";
import type { Bundle, Version } from "@honestonions/recipe-schema";
import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { createPageFetcher, PageError, type FetchPage } from "./fetch-page.ts";
import { commitVersions } from "./commit.ts";
import { listRefs } from "./objects.ts";

/** A Paprika export's largest accepted upload: 32 MiB, far more than a household's archive. */
export const MAX_IMPORT_BYTES = 32 * 1_048_576;

/** What `POST /api/v1/imports` queues: the household the archive belongs to, and the import's row. */
const ImportPayload = z.object({ namespaceId: z.uuid(), importId: z.uuid() });

/** What `POST /api/v1/imports/url` queues: the household, the import's row, and the page to read. */
const UrlImportPayload = ImportPayload.extend({ url: z.string() });

/** What an import row can be set to; `updatedAt` is always the database's clock. */
type ImportUpdate = Partial<typeof schema.imports.$inferInsert>;

/** Sets what an import row now says, and when. */
async function setImport(
  db: NodePgDatabase,
  namespaceId: string,
  importId: string,
  values: ImportUpdate,
): Promise<void> {
  await withNamespace(db, namespaceId, (tx) =>
    tx
      .update(schema.imports)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(eq(schema.imports.namespaceId, namespaceId), eq(schema.imports.id, importId))),
  );
}

/** The import's row when the job should run it, marked `running`; `undefined` when it is missing or finished. */
async function startImport(
  db: NodePgDatabase,
  namespaceId: string,
  importId: string,
): Promise<typeof schema.imports.$inferSelect | undefined> {
  return withNamespace(db, namespaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(schema.imports)
      .where(and(eq(schema.imports.namespaceId, namespaceId), eq(schema.imports.id, importId)))
      .limit(1);
    if (row === undefined || row.status === "done" || row.status === "failed") return undefined;
    await tx
      .update(schema.imports)
      .set({ status: "running", updatedAt: sql`now()` })
      .where(and(eq(schema.imports.namespaceId, namespaceId), eq(schema.imports.id, importId)));
    return row;
  });
}

/** Separates this import's saved sources from the household's other Paprika uids. */
async function heldBy(db: NodePgDatabase, namespaceId: string, savedRefs: ReadonlySet<string> = new Set()) {
  return withNamespace(db, namespaceId, async (tx) => {
    const sources = await tx
      .select({ ref: schema.sources.ref, uid: schema.sources.paprikaUid })
      .from(schema.sources)
      .where(eq(schema.sources.namespaceId, namespaceId));
    const savedUids = new Map<string, string | null>();
    const skipUids: string[] = [];
    for (const { ref, uid } of sources) {
      if (savedRefs.has(ref)) savedUids.set(ref, uid);
      else if (uid !== null) skipUids.push(uid);
    }
    const productIds = await tx.select({ id: schema.products.id }).from(schema.products);
    return { savedUids, skipUids, productIds: productIds.map(({ id }) => id) };
  });
}

/** The stems a new recipe must not take: every ref the household holds, and every Product id it has. */
async function takenStemsOf(db: NodePgDatabase, namespaceId: string, productIds: readonly string[]): Promise<string[]> {
  const held = await listRefs(db, namespaceId);
  return [...held.map(({ ref }) => ref.name), ...productIds];
}

/** Whether the household already imported this page: one of its private sources names it. */
async function heldUrl(db: NodePgDatabase, namespaceId: string, url: string): Promise<boolean> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ id: schema.sources.id })
      .from(schema.sources)
      .where(sql`${schema.sources.body}->'source'->>'url' = ${url}`)
      .limit(1),
  );
  return rows.length > 0;
}

/** The first Version and private source that identify a converted recipe on both storage and replay. */
function importedRecipe(bundle: Bundle) {
  const [implementation] = bundle.implementations;
  const product = bundle.products?.[0];
  const source = bundle.sources?.[0];
  const sourceId = source?.["id"];
  if (implementation === undefined || product === undefined || source === undefined || typeof sourceId !== "string")
    throw new Error("bundle is incomplete");
  const ref = product.id;
  const version: Version = { format: bundle.format, implementation, parents: [], lock: {} };
  const id = versionId(version);
  const added = { ref, title: implementation.name ?? implementation.id };
  const body = {
    source,
    ingredients: implementation.raw_ingredients ?? [],
    directions: implementation.nodes.flatMap((node) => (node.kind === "op" ? [node.text] : [])),
    notes: implementation.notes ?? [],
  };
  return { product, version, id, added, sourceId, body };
}

/** Matches a recipe without a uid against its source and immutable first Version, even if the ref moved. */
async function wasStored(db: NodePgDatabase, namespaceId: string, bundle: Bundle): Promise<boolean> {
  const { id, added, sourceId, body } = importedRecipe(bundle);
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ id: schema.sources.id })
      .from(schema.sources)
      .innerJoin(
        schema.objects,
        and(eq(schema.objects.namespaceId, schema.sources.namespaceId), eq(schema.objects.id, id)),
      )
      .where(
        and(
          eq(schema.sources.namespaceId, namespaceId),
          eq(schema.sources.ref, added.ref),
          eq(schema.sources.id, sourceId),
          eq(schema.sources.body, body),
        ),
      ),
  );
  return rows.length > 0;
}

/**
 * Stores one bundle whole in one transaction: its first Version, the ref that names it, its Product, its
 * private source text, and the import row's new `imported` count and `recipes`. Returns the ref and title the
 * import added, so the import can list them.
 */
async function storeBundle(
  db: NodePgDatabase,
  namespaceId: string,
  bundle: Bundle,
  paprikaUid: string | null,
  progress: { importId: string; imported: number; recipes: { ref: string; title: string }[] },
): Promise<{ ref: string; title: string }> {
  const { product, version, id, added, sourceId, body } = importedRecipe(bundle);
  const { ref } = added;
  const stored = await commitVersions(
    db,
    namespaceId,
    { versions: [{ body: version }], moves: [{ name: ref, expected: null, target: id }] },
    async (tx) => {
      // Not through `products`: a Product already held must fail the recipe, not be kept.
      await tx.insert(schema.products).values({ namespaceId, id: ref, body: product });
      await tx.insert(schema.sources).values({ namespaceId, id: sourceId, ref, paprikaUid, body });
      await tx
        .update(schema.imports)
        .set({
          imported: progress.imported + 1,
          recipes: [...progress.recipes, added],
          updatedAt: sql`now()`,
        })
        .where(and(eq(schema.imports.namespaceId, namespaceId), eq(schema.imports.id, progress.importId)));
    },
  );
  if (!stored.ok) throw new Error(`recipe was not stored: ${stored.reason}`);
  return added;
}

/** Runs one Paprika import: parse its archive, then store each recipe it holds. */
async function runPaprikaImport(db: NodePgDatabase, payload: unknown): Promise<void> {
  const { namespaceId, importId } = ImportPayload.parse(payload);
  const row = await startImport(db, namespaceId, importId);
  if (row === undefined) return;

  // Replay this import's entries with their original stems, including any uids repeated within the archive.
  const savedRefs = new Set(row.recipes.map(({ ref }) => ref));
  const { savedUids, skipUids, productIds } = await heldBy(db, namespaceId, savedRefs);
  const takenStems = await takenStemsOf(db, namespaceId, productIds);

  let parsed: ReturnType<typeof fromPaprika>;
  try {
    parsed = fromPaprika(Buffer.from(row.archive ?? "", "base64"), {
      retrieved: row.createdAt.toISOString().slice(0, 10),
      takenStems: takenStems.filter((stem) => !savedRefs.has(stem)),
      savedUids,
      skipUids,
    });
  } catch (error) {
    const errorMessage =
      error instanceof ArchiveTooLargeError ? "the Paprika export is too large to import" : "not a Paprika export";
    await setImport(db, namespaceId, importId, { status: "failed", error: errorMessage, archive: null });
    return;
  }

  const { bundles, uids, skipped } = parsed;
  const added = [...row.recipes];
  let imported = row.imported;
  let duplicates = parsed.duplicates;
  const total = bundles.length + parsed.duplicates + skipped.length;
  try {
    await setImport(db, namespaceId, importId, {
      total,
      duplicates,
      failures: skipped,
    });

    if (savedUids.size !== imported || savedUids.size !== added.length) throw new Error("inconsistent import progress");
    const seen = new Set<string>();
    for (const [index, bundle] of bundles.entries()) {
      const uid = uids[index];
      // A uid that repeats within one archive is held once: the second entry adds nothing.
      if (uid !== undefined && seen.has(uid)) {
        duplicates += 1;
        continue;
      }
      if (uid !== undefined) seen.add(uid);

      // Older retries could store the same uid-less entry twice. A write count is not an archive position.
      const ref = bundle.products?.[0]?.id;
      if (ref !== undefined && savedRefs.delete(ref)) {
        if (uid === undefined && !(await wasStored(db, namespaceId, bundle)))
          throw new Error("saved recipe does not match the archive");
        continue;
      }
      const stored = await storeBundle(db, namespaceId, bundle, uid ?? null, { importId, imported, recipes: added });
      added.push(stored);
      imported += 1;
    }

    // Preserve every committed ref, but don't claim success for a checkpoint with extra writes.
    if (savedRefs.size > 0) throw new Error("unmatched saved recipes");
    await setImport(db, namespaceId, importId, { status: "done", imported, duplicates, recipes: added, archive: null });
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: "import failed", archive: null });
    throw error;
  }
}

/** Runs one URL import: read the page's JSON-LD Recipe, then store it the way the Paprika job stores one. */
async function runUrlImport(db: NodePgDatabase, fetchPage: FetchPage, payload: unknown): Promise<void> {
  const { namespaceId, importId, url } = UrlImportPayload.parse(payload);
  const row = await startImport(db, namespaceId, importId);
  if (row === undefined) return;

  if (row.recipes.length > 0) {
    await setImport(db, namespaceId, importId, { status: "done", total: 1, imported: 1, duplicates: 0 });
    return;
  }

  if (await heldUrl(db, namespaceId, url)) {
    await setImport(db, namespaceId, importId, { status: "done", total: 1, duplicates: 1 });
    return;
  }

  const held = await heldBy(db, namespaceId);
  const takenStems = await takenStemsOf(db, namespaceId, held.productIds);

  let bundle: Bundle;
  try {
    const blocks = jsonLdBlocks(await fetchPage(url));
    const [recipe] = findRecipes(blocks);
    if (recipe === undefined) throw new PageError("no recipe found on the page");
    const slug = nextFree(new Set(takenStems), idStemOf(nameOf(recipe.name)));
    bundle = fromSchemaOrg(blocks, { retrieved: row.createdAt.toISOString().slice(0, 10), url, slug });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await setImport(db, namespaceId, importId, { status: "failed", error: reason });
    return;
  }

  try {
    await setImport(db, namespaceId, importId, { total: 1 });
    const added = await storeBundle(db, namespaceId, bundle, null, { importId, imported: 0, recipes: [] });
    await setImport(db, namespaceId, importId, { status: "done", total: 1, imported: 1, recipes: [added] });
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: "import failed" });
    throw error;
  }
}

/** `tasks` from @honestonions/db plus "import.paprika" and "import.url". */
export function importTasks(
  db: NodePgDatabase,
  options: { fetchPage?: FetchPage } = {},
): NonNullable<Parameters<typeof runDueJobs>[1]> {
  const fetchPage = options.fetchPage ?? createPageFetcher();
  return {
    ...tasks,
    "import.paprika": (payload) => runPaprikaImport(db, payload),
    "import.url": (payload) => runUrlImport(db, fetchPage, payload),
  };
}

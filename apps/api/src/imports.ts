// The import jobs: a Paprika archive or one public web page, each stored as first Versions, their Products,
// and their private source text. Every read and write runs inside `withNamespace`, so row-level security admits
// only the import's own household. The routes are in routes/; the worker that runs this is in main.ts.
import { findRecipes, fromPaprika, fromSchemaOrg, idStemOf, nameOf, nextFree } from "@honestonions/converters";
import { schema, tasks, withNamespace } from "@honestonions/db";
import type { runDueJobs } from "@honestonions/db";
import { versionId } from "@honestonions/recipe-schema";
import type { Bundle, Version } from "@honestonions/recipe-schema";
import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { createPageFetcher } from "./fetch-page.ts";
import type { FetchPage } from "./fetch-page.ts";
import { listRefs, moveRef, putVersion } from "./objects.ts";

/** A Paprika export's largest accepted upload: 32 MiB, far more than a household's archive. */
export const MAX_IMPORT_BYTES = 32 * 1_048_576;

/** What `POST /api/v1/imports` queues: the household the archive belongs to, and the import's row. */
const ImportPayload = z.object({ namespaceId: z.uuid(), importId: z.uuid() });

/** What `POST /api/v1/imports/url` queues: the same household and row, and the page to fetch. */
const UrlImportPayload = z.object({ namespaceId: z.uuid(), importId: z.uuid(), url: z.string() });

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

/** The uids the household already imported, and the Product ids its recipes' stems must not take. */
async function heldBy(db: NodePgDatabase, namespaceId: string): Promise<{ skipUids: string[]; productIds: string[] }> {
  return withNamespace(db, namespaceId, async (tx) => {
    const uids = await tx.select({ uid: schema.sources.paprikaUid }).from(schema.sources);
    const productIds = await tx.select({ id: schema.products.id }).from(schema.products);
    return {
      skipUids: uids.flatMap(({ uid }) => (uid === null ? [] : [uid])),
      productIds: productIds.map(({ id }) => id),
    };
  });
}

/** Whether the household already holds a private source whose page URL is `url`. */
async function urlHeld(db: NodePgDatabase, namespaceId: string, url: string): Promise<boolean> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ id: schema.sources.id })
      .from(schema.sources)
      .where(sql`${schema.sources.body}->'source'->>'url' = ${url}`)
      .limit(1),
  );
  return rows.length > 0;
}

/**
 * Stores one converted bundle: its first Version under its content id, the ref that names it, its Product,
 * and its private source text.
 */
async function storeBundle(
  db: NodePgDatabase,
  namespaceId: string,
  bundle: Bundle,
  uid: string | undefined,
): Promise<void> {
  const [implementation] = bundle.implementations;
  const product = bundle.products?.[0];
  const source = bundle.sources?.[0];
  const sourceId = source?.["id"];
  if (implementation === undefined || product === undefined || source === undefined || typeof sourceId !== "string")
    throw new Error("bundle is incomplete");
  const ref = product.id;
  const version: Version = { format: bundle.format, implementation, parents: [], lock: {} };
  const id = versionId(version);
  const stored = await putVersion(db, namespaceId, id, version);
  if (!stored.ok) throw new Error("stored Version id disagrees with its body");
  const moved = await moveRef(db, namespaceId, { name: ref, expected: null, target: stored.id });
  if (!moved.ok) throw new Error("ref did not move");
  const body = {
    source,
    ingredients: implementation.raw_ingredients ?? [],
    directions: implementation.nodes.flatMap((node) => (node.kind === "op" ? [node.text] : [])),
    notes: implementation.notes ?? [],
  };
  await withNamespace(db, namespaceId, async (tx) => {
    await tx.insert(schema.products).values({ namespaceId, id: ref, body: product });
    await tx.insert(schema.sources).values({ namespaceId, id: sourceId, ref, paprikaUid: uid ?? null, body });
  });
}

/** Runs one import: parse its archive, then store each recipe it holds. */
async function runPaprikaImport(db: NodePgDatabase, payload: unknown): Promise<void> {
  const { namespaceId, importId } = ImportPayload.parse(payload);
  const row = await startImport(db, namespaceId, importId);
  if (row === undefined) return;

  const held = await heldBy(db, namespaceId);
  const takenStems = [...(await listRefs(db, namespaceId)).map(({ ref }) => ref.name), ...held.productIds];

  let parsed: ReturnType<typeof fromPaprika>;
  try {
    parsed = fromPaprika(Buffer.from(row.archive ?? "", "base64"), {
      retrieved: row.createdAt.toISOString().slice(0, 10),
      takenStems,
      skipUids: held.skipUids,
    });
  } catch {
    await setImport(db, namespaceId, importId, { status: "failed", error: "not a Paprika export", archive: null });
    return;
  }

  const { bundles, uids, skipped } = parsed;
  let duplicates = parsed.duplicates;
  let imported = 0;
  try {
    await setImport(db, namespaceId, importId, {
      total: bundles.length + duplicates + skipped.length,
      duplicates,
      failures: skipped,
    });

    const seen = new Set<string>();
    for (const [index, bundle] of bundles.entries()) {
      const uid = uids[index];
      // A uid that repeats within one archive is held once: the second entry adds nothing.
      if (uid !== undefined && seen.has(uid)) {
        duplicates += 1;
        continue;
      }
      await storeBundle(db, namespaceId, bundle, uid);
      if (uid !== undefined) seen.add(uid);
      imported += 1;
    }

    await setImport(db, namespaceId, importId, { status: "done", imported, duplicates, archive: null });
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: "import failed", archive: null });
    throw error;
  }
}

/** Every schema.org JSON-LD value a page's script blocks hold; a block that isn't JSON holds nothing. */
function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  for (const match of html.matchAll(
    /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
  )) {
    try {
      blocks.push(JSON.parse(match[1] ?? ""));
    } catch {
      // A block that isn't JSON holds nothing to import.
    }
  }
  return blocks;
}

/** What a household is told about a failed import: the error's message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one URL import: read the page's Recipe, then store it as one L0 bundle with its source kept private. */
async function runUrlImport(db: NodePgDatabase, payload: unknown, fetchPage: FetchPage): Promise<void> {
  const { namespaceId, importId, url } = UrlImportPayload.parse(payload);
  const row = await startImport(db, namespaceId, importId);
  if (row === undefined) return;

  if (await urlHeld(db, namespaceId, url)) {
    await setImport(db, namespaceId, importId, { status: "done", total: 1, duplicates: 1 });
    return;
  }

  let blocks: unknown[];
  try {
    blocks = jsonLdBlocks(await fetchPage(url));
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: messageOf(error) });
    return;
  }
  const recipe = findRecipes(blocks)[0];
  if (recipe === undefined) {
    await setImport(db, namespaceId, importId, { status: "failed", error: "no recipe found on the page" });
    return;
  }

  const held = await heldBy(db, namespaceId);
  const takenStems = [...(await listRefs(db, namespaceId)).map(({ ref }) => ref.name), ...held.productIds];

  let bundle: Bundle;
  try {
    bundle = fromSchemaOrg(blocks, {
      retrieved: row.createdAt.toISOString().slice(0, 10),
      url,
      slug: nextFree(new Set(takenStems), idStemOf(nameOf(recipe.name))),
    });
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: messageOf(error) });
    return;
  }

  try {
    await storeBundle(db, namespaceId, bundle, undefined);
    await setImport(db, namespaceId, importId, { status: "done", total: 1, imported: 1 });
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: "import failed" });
    throw error;
  }
}

/** `tasks` from @honestonions/db plus the Paprika and URL import jobs. */
export function importTasks(
  db: NodePgDatabase,
  options: { fetchPage?: FetchPage } = {},
): NonNullable<Parameters<typeof runDueJobs>[1]> {
  const fetchPage = options.fetchPage ?? createPageFetcher();
  return {
    ...tasks,
    "import.paprika": (payload) => runPaprikaImport(db, payload),
    "import.url": (payload) => runUrlImport(db, payload, fetchPage),
  };
}

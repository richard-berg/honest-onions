// The Paprika import job: parse a stored archive, then store each recipe as a first Version, its Product, and
// its private source text. Every read and write runs inside `withNamespace`, so row-level security admits only
// the import's own household. The routes are in routes/; the worker that runs this is in main.ts.
import { fromPaprika } from "@honestonions/converters";
import { schema, tasks, withNamespace } from "@honestonions/db";
import type { runDueJobs } from "@honestonions/db";
import { versionId } from "@honestonions/recipe-schema";
import type { Version } from "@honestonions/recipe-schema";
import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { listRefs, moveRef, putVersion } from "./objects.ts";

/** A Paprika export's largest accepted upload: 32 MiB, far more than a household's archive. */
export const MAX_IMPORT_BYTES = 32 * 1_048_576;

/** What `POST /api/v1/imports` queues: the household the archive belongs to, and the import's row. */
const ImportPayload = z.object({ namespaceId: z.uuid(), importId: z.uuid() });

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
      if (uid !== undefined) seen.add(uid);
      imported += 1;
    }

    await setImport(db, namespaceId, importId, { status: "done", imported, duplicates, archive: null });
  } catch (error) {
    await setImport(db, namespaceId, importId, { status: "failed", error: "import failed", archive: null });
    throw error;
  }
}

/** `tasks` from @honestonions/db plus "import.paprika". */
export function importTasks(db: NodePgDatabase): NonNullable<Parameters<typeof runDueJobs>[1]> {
  return {
    ...tasks,
    "import.paprika": (payload) => runPaprikaImport(db, payload),
  };
}

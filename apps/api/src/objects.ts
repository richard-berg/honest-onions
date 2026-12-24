// Recipe Versions as immutable objects under their content ids, and refs (a recipe's head) that move only by
// compare-and-swap (ADR-003). The HTTP routes are in routes/; a conflict becomes a 409 there.
import { schema, withNamespace } from "@honestonions/db";
import { canonicalVersion, Ref, Version, versionId } from "@honestonions/recipe-schema";
import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

/** A Drizzle transaction opened by `withNamespace()`. */
export type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/** A Version's id when it's stored, or the id its body actually has when the claimed one is wrong. */
export type PutResult = { ok: true; id: string } | { ok: false; reason: "mismatch"; id: string };

/** A ref move's new `seq`, or why it didn't happen: a stale `expected`, or a `target` the namespace lacks. */
export type MoveResult =
  | { ok: true; seq: number }
  | { ok: false; reason: "conflict"; current: string | null }
  | { ok: false; reason: "missing-object" };

/**
 * Stores `body` under `claimedId` if the two agree on `tx`; a mismatch stores nothing and returns the id the
 * body really has. Storing a Version the namespace already has is `ok`.
 */
export async function putVersionIn(
  tx: Transaction,
  namespaceId: string,
  claimedId: string,
  body: unknown,
): Promise<PutResult> {
  const canonical = canonicalVersion(Version.parse(body));
  const id = versionId(canonical);
  if (id !== claimedId) return { ok: false, reason: "mismatch", id };
  await tx.insert(schema.objects).values({ namespaceId, id, kind: "version", body: canonical }).onConflictDoNothing();
  return { ok: true, id };
}

/**
 * Stores `body` under `claimedId` if the two agree; a mismatch stores nothing and returns the id the body
 * really has. Storing a Version the namespace already has is `ok`.
 */
export async function putVersion(
  db: NodePgDatabase,
  namespaceId: string,
  claimedId: string,
  body: unknown,
): Promise<PutResult> {
  return withNamespace(db, namespaceId, (tx) => putVersionIn(tx, namespaceId, claimedId, body));
}

/** Reads a Version the namespace holds, or `undefined` when it doesn't. */
export async function getVersion(db: NodePgDatabase, namespaceId: string, id: string): Promise<Version | undefined> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ body: schema.objects.body })
      .from(schema.objects)
      .where(and(eq(schema.objects.namespaceId, namespaceId), eq(schema.objects.id, id)))
      .limit(1),
  );
  const row = rows[0];
  return row === undefined ? undefined : Version.parse(row.body);
}

/**
 * Moves `name` from `expected` to `target` in one statement on `tx`, so of two moves from one target exactly
 * one wins. `expected: null` creates the ref; the first `seq` is 1 and each move adds 1.
 */
export async function moveRefIn(
  tx: Transaction,
  namespaceId: string,
  move: { name: string; expected: string | null; target: string },
): Promise<MoveResult> {
  const name = Ref.shape.name.parse(move.name);
  const held = await tx
    .select({ id: schema.objects.id })
    .from(schema.objects)
    .where(and(eq(schema.objects.namespaceId, namespaceId), eq(schema.objects.id, move.target)))
    .limit(1);
  if (held.length === 0) return { ok: false, reason: "missing-object" };

  const moved =
    move.expected === null
      ? await tx
          .insert(schema.refs)
          .values({ namespaceId, name, target: move.target, seq: 1 })
          .onConflictDoNothing()
          .returning({ seq: schema.refs.seq })
      : await tx
          .update(schema.refs)
          .set({ target: move.target, seq: sql`${schema.refs.seq} + 1`, updatedAt: sql`now()` })
          .where(
            and(
              eq(schema.refs.namespaceId, namespaceId),
              eq(schema.refs.name, name),
              eq(schema.refs.target, move.expected),
            ),
          )
          .returning({ seq: schema.refs.seq });
  const won = moved[0];
  if (won !== undefined) return { ok: true, seq: won.seq };

  const current = await tx
    .select({ target: schema.refs.target })
    .from(schema.refs)
    .where(and(eq(schema.refs.namespaceId, namespaceId), eq(schema.refs.name, name)))
    .limit(1);
  return { ok: false, reason: "conflict", current: current[0]?.target ?? null };
}

/**
 * Moves `name` from `expected` to `target` in one statement, so of two moves from one target exactly one wins.
 * `expected: null` creates the ref; the first `seq` is 1 and each move adds 1.
 */
export async function moveRef(
  db: NodePgDatabase,
  namespaceId: string,
  move: { name: string; expected: string | null; target: string },
): Promise<MoveResult> {
  return withNamespace(db, namespaceId, (tx) => moveRefIn(tx, namespaceId, move));
}

/** One ref the namespace holds, the Version it points at, and when it last moved. */
export type HeldRef = { ref: Ref; version: Version; updatedAt: Date };

/** Every ref the namespace holds, by name in code-unit order, each with the Version it points at. */
export async function listRefs(db: NodePgDatabase, namespaceId: string): Promise<HeldRef[]> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({
        name: schema.refs.name,
        target: schema.refs.target,
        seq: schema.refs.seq,
        updatedAt: schema.refs.updatedAt,
        body: schema.objects.body,
      })
      .from(schema.refs)
      .innerJoin(
        schema.objects,
        and(eq(schema.objects.namespaceId, schema.refs.namespaceId), eq(schema.objects.id, schema.refs.target)),
      )
      .where(eq(schema.refs.namespaceId, namespaceId))
      .orderBy(sql`${schema.refs.name} collate "C"`),
  );
  return rows.map((row) => ({
    ref: Ref.parse({ name: row.name, target: row.target, seq: row.seq }),
    version: Version.parse(row.body),
    updatedAt: row.updatedAt,
  }));
}

/** Reads a ref the namespace holds, or `undefined` when it doesn't. */
export async function getRef(db: NodePgDatabase, namespaceId: string, name: string): Promise<Ref | undefined> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ name: schema.refs.name, target: schema.refs.target, seq: schema.refs.seq })
      .from(schema.refs)
      .where(and(eq(schema.refs.namespaceId, namespaceId), eq(schema.refs.name, name)))
      .limit(1),
  );
  const row = rows[0];
  return row === undefined ? undefined : Ref.parse(row);
}

// The server's half of the object sync protocol (docs/sync-protocol.md): which objects a client lacks, and
// storing the ones it sends, through `commitVersions()` in commit.ts. Every query runs inside `withNamespace`.
import { schema, withNamespace } from "@honestonions/db";
import { Ref, Version } from "@honestonions/recipe-schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { commitVersions, dependenciesOf } from "./commit.ts";

/** The most objects one fetch returns or one push carries. */
export const SYNC_BATCH = 100;

/**
 * Everything `roots` reach through `dependencies` (what each held object needs), dependencies before the
 * objects that need them. An id in `skip`, or one that isn't a key, is left out and not walked through.
 */
export function closureOf(
  dependencies: ReadonlyMap<string, readonly string[]>,
  roots: readonly string[],
  skip: ReadonlySet<string> = new Set(),
): string[] {
  const done = new Set(skip);
  const out: string[] = [];
  // A stack rather than recursion: a history is as deep as its number of saves.
  const stack = roots.map((id) => ({ id, walked: false })).reverse();
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const { id, walked } = top;
    const needs = dependencies.get(id);
    if (needs === undefined || done.has(id)) continue;
    if (walked) {
      done.add(id);
      out.push(id);
      continue;
    }
    stack.push({ id, walked: true });
    for (let i = needs.length - 1; i >= 0; i--) {
      const need = needs[i];
      if (need !== undefined) stack.push({ id: need, walked: false });
    }
  }
  return out;
}

/** What a fetch answers: every ref, a batch of the objects the client lacks, and whether there are more. */
export interface Fetched {
  refs: Ref[];
  objects: { id: string; body: Version }[];
  more: boolean;
}

/**
 * The objects reachable from `want` (every ref's target when omitted) that aren't reachable from `have`,
 * dependencies first, at most `SYNC_BATCH` of them. So a client holding a batch holds each object's closure.
 */
export async function fetchObjects(
  db: NodePgDatabase,
  namespaceId: string,
  request: { want?: readonly string[] | undefined; have: readonly string[] },
): Promise<Fetched> {
  return withNamespace(db, namespaceId, async (tx) => {
    // Refs before objects: a concurrent push stores objects first, so every ref read here has its target below.
    const refRows = await tx
      .select({ name: schema.refs.name, target: schema.refs.target, seq: schema.refs.seq })
      .from(schema.refs)
      .where(eq(schema.refs.namespaceId, namespaceId))
      .orderBy(sql`${schema.refs.name} collate "C"`);
    const refs = refRows.map((row) => Ref.parse(row));
    const graph = await tx
      .select({
        id: schema.objects.id,
        parents: sql<unknown>`${schema.objects.body} -> 'parents'`,
        lock: sql<unknown>`${schema.objects.body} -> 'lock'`,
      })
      .from(schema.objects)
      .where(eq(schema.objects.namespaceId, namespaceId));
    const dependencies = new Map(
      graph.map((row) => [
        row.id,
        dependenciesOf({ parents: Version.shape.parents.parse(row.parents), lock: Version.shape.lock.parse(row.lock) }),
      ]),
    );

    const held = new Set(closureOf(dependencies, request.have));
    const missing = closureOf(dependencies, request.want ?? refs.map((ref) => ref.target), held);
    const batch = missing.slice(0, SYNC_BATCH);
    const rows =
      batch.length === 0
        ? []
        : await tx
            .select({ id: schema.objects.id, body: schema.objects.body })
            .from(schema.objects)
            .where(and(eq(schema.objects.namespaceId, namespaceId), inArray(schema.objects.id, batch)));
    const bodies = new Map(rows.map((row) => [row.id, row.body]));
    return {
      refs,
      objects: batch.map((id) => ({ id, body: Version.parse(bodies.get(id)) })),
      more: missing.length > batch.length,
    };
  });
}

/** Why a pushed object is refused, as the path to it under the request's `objects`. */
export type PushError = { path: (string | number)[]; code: string };

/**
 * Stores every object, or none: each body must be a Version under its own content id, and everything it needs
 * must be in the batch or already held, so the namespace never gains a history with a hole.
 */
export async function storeObjects(
  db: NodePgDatabase,
  namespaceId: string,
  objects: readonly { id: string; body: unknown }[],
): Promise<PushError[]> {
  const stored = await commitVersions(db, namespaceId, { versions: objects });
  if (stored.ok) return [];
  if (stored.reason !== "invalid") throw new Error("a commit without ref moves can only be refused as invalid");
  // One error for all of an object's missing dependencies, pointing at its body.
  const reported = new Set<number>();
  return stored.refusals.flatMap(({ index, path, code, missing }) => {
    if (!missing) return [{ path: [index, ...path], code }];
    if (reported.has(index)) return [];
    reported.add(index);
    return [{ path: [index, "body"], code }];
  });
}

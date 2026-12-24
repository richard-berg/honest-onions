// The server's half of the object sync protocol (docs/sync-protocol.md): which objects a client lacks, and
// storing the ones it sends. Refs move through `moveRef` in objects.ts. Every query runs inside `withNamespace`.
import { schema, withNamespace } from "@honestonions/db";
import { compareCodeUnits, unusableRecipe } from "@honestonions/engines/core";
import { canonicalVersion, Ref, Version, versionId } from "@honestonions/recipe-schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

/** The most objects one fetch returns or one push carries. */
export const SYNC_BATCH = 100;

/** The content ids a Version needs: its parents, then its Lock's Versions by key. */
export function dependenciesOf(version: Pick<Version, "parents" | "lock">): string[] {
  const locked = Object.keys(version.lock)
    .sort(compareCodeUnits)
    .flatMap((key) => version.lock[key] ?? []);
  return [...version.parents, ...locked];
}

/** A reason a Version can't be stored or used: a pointer under its body, its code, and whether it's a missing dependency. */
export interface VersionProblem {
  pointer: string;
  code: string;
  /** True when the Version's parent or Lock names an id the household doesn't hold. */
  missing: boolean;
}

const escapePointer = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

/**
 * The problems that make a Version unusable: a quantity or scale param default that isn't a quantity, a
 * recipe-graph cycle, and any parent or Lock entry not in `held`.
 */
export function versionProblems(
  version: Pick<Version, "implementation" | "parents" | "lock">,
  held: ReadonlySet<string>,
): VersionProblem[] {
  const problems: VersionProblem[] = [];
  const unusable = unusableRecipe(version.implementation);
  for (const { name } of unusable.badDefaults)
    problems.push({ pointer: `/implementation/params/${escapePointer(name)}/default`, code: "custom", missing: false });
  if (unusable.cycle !== undefined) problems.push({ pointer: "/implementation/nodes", code: "custom", missing: false });
  const missing = new Set(dependenciesOf(version).filter((id) => !held.has(id)));
  version.parents.forEach((id, index) => {
    if (missing.has(id)) problems.push({ pointer: `/parents/${index}`, code: "custom", missing: true });
  });
  for (const key of Object.keys(version.lock).sort(compareCodeUnits)) {
    const id = version.lock[key];
    if (id !== undefined && missing.has(id))
      problems.push({ pointer: `/lock/${escapePointer(key)}`, code: "custom", missing: true });
  }
  return problems;
}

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

/** `body`'s canonical form and content id, or `undefined` when it has none (a repeated set element, say). */
function identify(body: Version): { id: string; canonical: Version } | undefined {
  try {
    const canonical = canonicalVersion(body);
    return { id: versionId(canonical), canonical };
  } catch {
    return undefined;
  }
}

/**
 * Stores every object, or none: each body must be a Version under its own content id, and everything it needs
 * must be in the batch or already held, so the namespace never gains a history with a hole.
 */
export async function storeObjects(
  db: NodePgDatabase,
  namespaceId: string,
  objects: readonly { id: string; body: unknown }[],
): Promise<PushError[]> {
  const errors: PushError[] = [];
  const valid: { index: number; id: string; canonical: Version }[] = [];
  objects.forEach((object, index) => {
    const parsed = Version.safeParse(object.body);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        errors.push({ path: [index, "body", ...issue.path.map(String)], code: issue.code });
      return;
    }
    const identified = identify(parsed.data);
    if (identified === undefined) errors.push({ path: [index, "body"], code: "custom" });
    else if (identified.id !== object.id) errors.push({ path: [index, "id"], code: "custom" });
    else valid.push({ index, ...identified });
  });
  if (errors.length > 0 || valid.length === 0) return errors;

  return withNamespace(db, namespaceId, async (tx) => {
    const sent = new Set(valid.map((object) => object.id));
    const outside = [...new Set(valid.flatMap((object) => dependenciesOf(object.canonical)))].filter(
      (id) => !sent.has(id),
    );
    const rows =
      outside.length === 0
        ? []
        : await tx
            .select({ id: schema.objects.id })
            .from(schema.objects)
            .where(and(eq(schema.objects.namespaceId, namespaceId), inArray(schema.objects.id, outside)));
    const held = new Set([...sent, ...rows.map((row) => row.id)]);
    const refused: PushError[] = [];
    for (const object of valid) {
      const problems = versionProblems(object.canonical, held);
      if (problems.some((problem) => problem.missing)) refused.push({ path: [object.index, "body"], code: "custom" });
      for (const problem of problems) {
        if (problem.missing) continue;
        refused.push({
          path: [object.index, "body", ...problem.pointer.split("/").slice(1)],
          code: problem.code,
        });
      }
    }
    if (refused.length > 0) return refused;
    await tx
      .insert(schema.objects)
      .values(valid.map(({ id, canonical }) => ({ namespaceId, id, kind: "version" as const, body: canonical })))
      .onConflictDoNothing();
    return [];
  });
}

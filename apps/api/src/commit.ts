// The one way the server writes recipe Versions: it checks them, then stores the Versions, the ref moves, and the
// Products in one transaction, all or none. Every write path goes through `commitVersions()`.
import { schema, withNamespace } from "@honestonions/db";
import { compareCodeUnits, lockProblems, unusableRecipe, usesIn } from "@honestonions/engines/core";
import { canonicalVersion, type Product, Version, versionId } from "@honestonions/recipe-schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { containsInvalidJsonbText } from "./jsonb.ts";
import { moveRefIn, type Transaction } from "./objects.ts";

/** The content ids a Version needs: its parents, then its Lock's Versions by key. */
export function dependenciesOf(version: Pick<Version, "parents" | "lock">): string[] {
  const locked = Object.keys(version.lock)
    .sort(compareCodeUnits)
    .flatMap((key) => version.lock[key] ?? []);
  return [...version.parents, ...locked];
}

/** A reason a Version can't be stored or used: a pointer under its body, its code, and whether it's a missing dependency. */
interface VersionProblem {
  pointer: string;
  code: string;
  /** True when the Version's parent or Lock names an id the household doesn't hold. */
  missing: boolean;
}

const escapePointer = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

/** Reports an unusable recipe, missing parents, and each invalid Lock key. */
function versionProblems(
  version: Pick<Version, "implementation" | "parents" | "lock">,
  held: ReadonlySet<string>,
  versions: ReadonlyMap<string, Version>,
): VersionProblem[] {
  const problems: VersionProblem[] = [];
  const unusable = unusableRecipe(version.implementation);
  for (const port of unusable.missingOutputs)
    problems.push({ pointer: `/implementation/outputs/${escapePointer(port)}`, code: "custom", missing: false });
  for (const index of unusable.badNodes)
    problems.push({ pointer: `/implementation/nodes/${index}`, code: "custom", missing: false });
  for (const { name } of unusable.badDefaults)
    problems.push({ pointer: `/implementation/params/${escapePointer(name)}/default`, code: "custom", missing: false });
  if (unusable.cycle !== undefined || unusable.invalidBranches)
    problems.push({ pointer: "/implementation/nodes", code: "custom", missing: false });
  version.parents.forEach((id, index) => {
    if (!held.has(id)) problems.push({ pointer: `/parents/${index}`, code: "custom", missing: true });
  });
  for (const { at } of lockProblems(version, versions)) {
    const id = version.lock[at];
    problems.push({
      pointer: `/lock/${escapePointer(at)}`,
      code: "custom",
      missing: Object.hasOwn(version.lock, at) && id !== undefined && !held.has(id),
    });
  }
  return problems;
}

/** A Version to store. `id` is what its sender claims it is; without one the server names it. */
interface NewVersion {
  id?: string;
  body: unknown;
}

/** A compare-and-swap ref move; `expected: null` creates the ref. */
interface RefMove {
  name: string;
  expected: string | null;
  target: string;
}

interface Commit {
  versions?: readonly NewVersion[];
  moves?: readonly RefMove[];
  /** Added when the household lacks them; one it already has is left as it is. */
  products?: readonly Product[];
}

/**
 * Why a Version was refused: its place in `Commit.versions`, and the path under its sender's object (`id`, or
 * `body` and on), as JSON pointer segments.
 */
interface Refusal {
  index: number;
  path: (string | number)[];
  code: string;
  /** True when the Version names a parent or Lock id that's neither held nor in this commit. */
  missing: boolean;
}

/** What was stored (ids and each move's new `seq`, in the request's order), or why nothing was. */
export type CommitResult =
  | { ok: true; ids: string[]; seqs: number[] }
  | { ok: false; reason: "invalid"; refusals: Refusal[] }
  | { ok: false; reason: "conflict"; name: string; current: string | null }
  | { ok: false; reason: "missing-object"; name: string };

type Checked = { index: number; id: string; canonical: Version };

/** Thrown inside the transaction to roll it back with the answer to give. */
class Refused extends Error {
  readonly result: CommitResult;
  constructor(result: CommitResult) {
    super("commit refused");
    this.result = result;
  }
}

/** Each Version in canonical form under its content id, or why it has none. Reads nothing. */
function identify(versions: readonly NewVersion[]): { checked: Checked[]; refusals: Refusal[] } {
  const checked: Checked[] = [];
  const refusals: Refusal[] = [];
  versions.forEach(({ id: claimed, body }, index) => {
    const parsed = Version.safeParse(body);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        refusals.push({ index, path: ["body", ...issue.path.map(String)], code: issue.code, missing: false });
      return;
    }
    if (containsInvalidJsonbText(parsed.data)) {
      refusals.push({ index, path: ["body"], code: "custom", missing: false });
      return;
    }
    let canonical: Version;
    let id: string;
    try {
      canonical = canonicalVersion(parsed.data);
      id = versionId(canonical);
    } catch {
      // No canonical form (a repeated set element, say).
      refusals.push({ index, path: ["body"], code: "custom", missing: false });
      return;
    }
    if (claimed !== undefined && claimed !== id) refusals.push({ index, path: ["id"], code: "custom", missing: false });
    else checked.push({ index, id, canonical });
  });
  return { checked, refusals };
}

/** Checks each Version against both the namespace's objects and the entire incoming batch. */
async function refusalsAgainstHeld(
  tx: Transaction,
  namespaceId: string,
  checked: readonly Checked[],
): Promise<Refusal[]> {
  const versions = new Map(checked.map(({ id, canonical }) => [id, canonical]));
  const held = new Set(versions.keys());
  const outside = [...new Set(checked.flatMap(({ canonical }) => dependenciesOf(canonical)))].filter(
    (id) => !held.has(id),
  );
  if (outside.length > 0) {
    // Parents and surplus Lock entries need only an existence check. Fetch bodies for direct recipe pins.
    const children = new Set<string>();
    for (const { canonical } of checked) {
      for (const { at, use } of usesIn(canonical.implementation)) {
        if (!("implementation" in use.select) || !Object.hasOwn(canonical.lock, at)) continue;
        const id = canonical.lock[at];
        if (id !== undefined && !held.has(id)) children.add(id);
      }
    }
    const rows = await tx
      .select({
        id: schema.objects.id,
        body: sql<unknown>`case when ${inArray(schema.objects.id, [...children])} then ${schema.objects.body} end`,
      })
      .from(schema.objects)
      .where(and(eq(schema.objects.namespaceId, namespaceId), inArray(schema.objects.id, outside)));
    for (const { id, body } of rows) {
      held.add(id);
      if (body !== null) versions.set(id, Version.parse(body));
    }
  }
  return checked.flatMap(({ index, canonical }) =>
    versionProblems(canonical, held, versions).map(({ pointer, code, missing }): Refusal => {
      return { index, path: ["body", ...pointer.split("/").slice(1)], code, missing };
    }),
  );
}

/**
 * Stores the Versions, moves the refs, and adds the Products, all or none, in one transaction. `also` writes
 * whatever else must stand or fall with them; if it throws, nothing is stored.
 */
export async function commitVersions(
  db: NodePgDatabase,
  namespaceId: string,
  commit: Commit,
  also?: (tx: Transaction) => Promise<void>,
): Promise<CommitResult> {
  const { checked, refusals } = identify(commit.versions ?? []);
  if (refusals.length > 0) return { ok: false, reason: "invalid", refusals };

  try {
    return await withNamespace(db, namespaceId, async (tx): Promise<CommitResult> => {
      if (checked.length > 0) {
        const refused = await refusalsAgainstHeld(tx, namespaceId, checked);
        if (refused.length > 0) return { ok: false, reason: "invalid", refusals: refused };
        await tx
          .insert(schema.objects)
          .values(checked.map(({ id, canonical }) => ({ namespaceId, id, kind: "version" as const, body: canonical })))
          .onConflictDoNothing();
      }

      const seqs: number[] = [];
      for (const move of commit.moves ?? []) {
        const moved = await moveRefIn(tx, namespaceId, move);
        if (moved.ok) seqs.push(moved.seq);
        else if (moved.reason === "conflict")
          throw new Refused({ ok: false, reason: "conflict", name: move.name, current: moved.current });
        else throw new Refused({ ok: false, reason: "missing-object", name: move.name });
      }

      const products = commit.products ?? [];
      if (products.length > 0)
        await tx
          .insert(schema.products)
          .values(products.map((product) => ({ namespaceId, id: product.id, body: product })))
          .onConflictDoNothing();
      await also?.(tx);
      return { ok: true, ids: checked.map(({ id }) => id), seqs };
    });
  } catch (error) {
    if (error instanceof Refused) return error.result;
    throw error;
  }
}

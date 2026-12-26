// The conversion job: one L0 recipe becomes a draft L2 Version on `draft/<ref>`, with a `conversions` row
// recording what the pipeline did and what a reviewer should know. The routes are in `routes/conversions.ts` and the worker
// wiring in `conversion-setup.ts`; every namespaced read and write runs inside `withNamespace`, so row-level security admits only the
// household's own rows.
import { convert, EmptyReplyError, type Complete, type ConversionSource } from "@honestonions/conversion";
import { enqueueJob, schema, tasks, withNamespace } from "@honestonions/db";
import type { runDueJobs } from "@honestonions/db";
import { compareCodeUnits } from "@honestonions/engines/core";
import { versionId } from "@honestonions/recipe-schema";
import type { Implementation, Version } from "@honestonions/recipe-schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { LlmCapExceededError } from "./llm/llm.ts";
import { commitVersions } from "./commit.ts";
import { getRef, getVersion, type Transaction } from "./objects.ts";

/** What a conversion job is queued with: the household, and the conversion's row. */
const ConversionPayload = z.object({ namespaceId: z.uuid(), conversionId: z.uuid() });

/** What a source row's body holds: where it came from, its ingredient lines, and its directions. */
export const SourceBody = z.object({
  source: z.object({ url: z.string().optional() }),
  ingredients: z.array(z.string()),
  directions: z.array(z.string()),
});

/** What a conversion row can be set to; `updatedAt` is always the database's clock. */
type ConversionUpdate = Partial<typeof schema.conversions.$inferInsert>;

/** What the job needs from its caller: the model's completion, by household and model id. */
type ConversionOptions = { complete: (namespaceId: string, model: string) => Complete };

/** Stops a superseded worker, rolling back any draft it was about to store. */
class SupersededConversion extends Error {}

/** Updates the job's row only while it still owns the conversion. */
async function updateRunning(
  tx: Transaction,
  namespaceId: string,
  conversionId: string,
  values: ConversionUpdate,
): Promise<boolean> {
  const { rowCount } = await tx
    .update(schema.conversions)
    .set({ ...values, updatedAt: sql`now()` })
    .where(
      and(
        eq(schema.conversions.namespaceId, namespaceId),
        eq(schema.conversions.id, conversionId),
        eq(schema.conversions.status, "running"),
      ),
    );
  return rowCount === 1;
}

/** A job's claim on a conversion: its `queued` row, the row's earlier job died while `running`, or nothing to do. */
type StartConversion =
  { kind: "claimed"; row: typeof schema.conversions.$inferSelect } | { kind: "interrupted" } | { kind: "skip" };

/** Claims a `queued` conversion row as `running`; a `running` row means its earlier job died, and a finished one is skipped. */
async function startConversion(
  db: NodePgDatabase,
  namespaceId: string,
  conversionId: string,
): Promise<StartConversion> {
  return withNamespace(db, namespaceId, async (tx) => {
    const [row] = await tx
      .select()
      .from(schema.conversions)
      .where(and(eq(schema.conversions.namespaceId, namespaceId), eq(schema.conversions.id, conversionId)))
      .limit(1)
      .for("update");
    if (row === undefined || row.status === "done" || row.status === "failed") return { kind: "skip" };
    if (row.status === "running") return { kind: "interrupted" };
    await tx
      .update(schema.conversions)
      .set({ status: "running", updatedAt: sql`now()` })
      .where(and(eq(schema.conversions.namespaceId, namespaceId), eq(schema.conversions.id, conversionId)));
    return { kind: "claimed", row };
  });
}

/** The private source text behind `ref`, or `undefined` when the household has none. */
async function sourceRowOf(
  db: NodePgDatabase,
  namespaceId: string,
  ref: string,
): Promise<{ id: string; body: unknown } | undefined> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ id: schema.sources.id, body: schema.sources.body })
      .from(schema.sources)
      .where(and(eq(schema.sources.namespaceId, namespaceId), eq(schema.sources.ref, ref)))
      .limit(1),
  );
  return rows[0];
}

/** The household's Product ids in code-unit order: the ones the pipeline offers the model to reuse. */
async function knownProductsOf(db: NodePgDatabase, namespaceId: string): Promise<string[]> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx.select({ id: schema.products.id }).from(schema.products),
  );
  return rows.map(({ id }) => id).sort(compareCodeUnits);
}

/** The L0 provenance without its note, which only said the recipe was unparsed. */
function withoutNote(provenance: NonNullable<Implementation["provenance"]>): NonNullable<Implementation["provenance"]> {
  const rest = { ...provenance };
  delete rest.note;
  return rest;
}

/** The draft's Implementation: the bundle's, wearing the L0 recipe's id, name, notes, and provenance. */
function draftOf(l0: Implementation, bundle: Implementation): Implementation {
  return {
    ...bundle,
    id: l0.id,
    ...(l0.name === undefined ? {} : { name: l0.name }),
    ...(l0.notes === undefined ? {} : { notes: l0.notes }),
    ...(l0.provenance === undefined ? {} : { provenance: withoutNote(l0.provenance) }),
  };
}

/** The source as the pipeline reads it: the row's id without `src-`, the L0 title, and its lines. */
function conversionSourceOf(
  sourceRow: { id: string },
  l0: Implementation,
  body: z.output<typeof SourceBody>,
): ConversionSource {
  const id = sourceRow.id.replace(/^src-/, "");
  return {
    id,
    title: l0.name ?? l0.id,
    ...(body.source.url === undefined ? {} : { url: body.source.url }),
    ingredients: body.ingredients,
    steps: body.directions,
  };
}

/** Runs one conversion: read the L0 recipe and its source, convert it, then store the draft it made. */
async function runConversion(db: NodePgDatabase, options: ConversionOptions, payload: unknown): Promise<void> {
  const { namespaceId, conversionId } = ConversionPayload.parse(payload);
  const started = await startConversion(db, namespaceId, conversionId);
  if (started.kind === "skip") return;
  const update = (values: ConversionUpdate) =>
    withNamespace(db, namespaceId, (tx) => updateRunning(tx, namespaceId, conversionId, values));
  const fail = (error: string) => update({ status: "failed", error });
  if (started.kind === "interrupted") {
    await fail("conversion was interrupted");
    return;
  }
  const row = started.row;

  try {
    const ref = await getRef(db, namespaceId, row.ref);
    const head = ref === undefined ? undefined : await getVersion(db, namespaceId, ref.target);
    if (ref === undefined || head === undefined) {
      await fail("no such recipe");
      return;
    }
    if (head.implementation.maturity !== "L0") {
      await fail("not an L0 recipe");
      return;
    }

    const sourceRow = await sourceRowOf(db, namespaceId, row.ref);
    if (sourceRow === undefined) {
      await fail("no source text");
      return;
    }
    const source = conversionSourceOf(sourceRow, head.implementation, SourceBody.parse(sourceRow.body));
    const knownProducts = await knownProductsOf(db, namespaceId);

    const model = options.complete(namespaceId, row.model);
    // Before each model call, mark the running row as still heard from, so an interruption can be told from work in progress.
    const complete: Complete = async (messages) => {
      if (!(await update({}))) throw new SupersededConversion();
      return model(messages);
    };
    const conversion = await convert(source, { complete, knownProducts });

    const failures = conversion.failures.map(({ stage, problems }) => ({ stage, problems: [...problems] }));
    const [implementation] = conversion.bundle?.implementations ?? [];
    if (conversion.bundle === undefined || implementation === undefined) {
      await update({
        status: "failed",
        error: "the model's replies didn't pass the checks",
        failures,
      });
      return;
    }

    const draft: Version = {
      format: conversion.bundle.format,
      parents: [ref.target],
      lock: {},
      implementation: draftOf(head.implementation, implementation),
    };
    const draftRef = `draft/${row.ref}`;
    const held = await getRef(db, namespaceId, draftRef);
    const draftId = versionId(draft);
    const stored = await commitVersions(
      db,
      namespaceId,
      {
        versions: [{ body: draft }],
        moves: [{ name: draftRef, expected: held?.target ?? null, target: draftId }],
        products: conversion.bundle.products ?? [],
      },
      async (tx) => {
        const finished = await updateRunning(tx, namespaceId, conversionId, {
          status: "done",
          draft: draftId,
          warnings: [...conversion.warnings],
          failures,
        });
        if (!finished) throw new SupersededConversion();
      },
    );
    if (!stored.ok) throw new Error(`draft was not stored: ${stored.reason}`);
  } catch (error) {
    if (error instanceof SupersededConversion) return;
    if (error instanceof LlmCapExceededError) {
      await fail("the monthly LLM cap is spent");
      return;
    }
    if (error instanceof EmptyReplyError) {
      await fail("the model gave no answer; try again");
      return;
    }
    if (await fail("conversion failed")) throw error;
  }
}

/** Stores a queued row and enqueues "convert.l2" in one transaction, or returns the ref's conversion already in progress. */
export function queueConversion(
  db: NodePgDatabase,
  namespaceId: string,
  request: { ref: string; model: string },
): Promise<{ id: string }> {
  return withNamespace(db, namespaceId, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${namespaceId}), hashtext(${request.ref}))`);
    const [existing] = await tx
      .select({
        id: schema.conversions.id,
        status: schema.conversions.status,
        stale: sql<boolean>`${schema.conversions.updatedAt} < now() - interval '10 minutes'`,
      })
      .from(schema.conversions)
      .where(
        and(
          eq(schema.conversions.namespaceId, namespaceId),
          eq(schema.conversions.ref, request.ref),
          inArray(schema.conversions.status, ["queued", "running"]),
        ),
      )
      .limit(1)
      // Keep the stale check and interruption together against heartbeats and completion.
      .for("update");
    if (existing !== undefined) {
      if (existing.status !== "running" || !existing.stale) return { id: existing.id };
      await tx
        .update(schema.conversions)
        .set({ status: "failed", error: "conversion was interrupted", updatedAt: sql`now()` })
        .where(and(eq(schema.conversions.namespaceId, namespaceId), eq(schema.conversions.id, existing.id)));
    }
    const [row] = await tx
      .insert(schema.conversions)
      .values({ namespaceId, ref: request.ref, model: request.model, status: "queued" })
      .returning({ id: schema.conversions.id });
    if (row === undefined) throw new Error("conversion was not stored");
    await enqueueJob(tx, "convert.l2", { namespaceId, conversionId: row.id });
    return row;
  });
}

/** The "convert.l2" task, and only it. `complete` gives the model that the row names, for that household. */
export function conversionTasks(
  db: NodePgDatabase,
  options: { complete: (namespaceId: string, model: string) => Complete },
): NonNullable<Parameters<typeof runDueJobs>[1]> {
  return {
    ...tasks,
    "convert.l2": (payload) => runConversion(db, options, payload),
  };
}

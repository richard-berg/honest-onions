// The conversion job: one L0 recipe becomes a draft L2 Version on `draft/<ref>`, with a `conversions` row
// recording what the pipeline did and what a reviewer should know. The routes and the worker wiring are in
// #161; every namespaced read and write runs inside `withNamespace`, so row-level security admits only the
// household's own rows.
import { convert, type Complete, type ConversionSource } from "@honestonions/conversion";
import { enqueueJob, schema, tasks, withNamespace } from "@honestonions/db";
import type { runDueJobs } from "@honestonions/db";
import { compareCodeUnits } from "@honestonions/engines/core";
import { versionId } from "@honestonions/recipe-schema";
import type { Implementation, Version } from "@honestonions/recipe-schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { LlmCapExceededError } from "./llm/llm.ts";
import { getRef, getVersion, moveRef, putVersion } from "./objects.ts";

/** What a conversion job is queued with: the household, and the conversion's row. */
const ConversionPayload = z.object({ namespaceId: z.uuid(), conversionId: z.uuid() });

/** What a source row's body holds: where it came from, its ingredient lines, and its directions. */
const SourceBody = z.object({
  source: z.object({ url: z.string().optional() }),
  ingredients: z.array(z.string()),
  directions: z.array(z.string()),
});

/** What a conversion row can be set to; `updatedAt` is always the database's clock. */
type ConversionUpdate = Partial<typeof schema.conversions.$inferInsert>;

/** What the job needs from its caller: the model's completion, by household and model id. */
type ConversionOptions = { complete: (namespaceId: string, model: string) => Complete };

/** Sets what a conversion row now says, and when. */
async function setConversion(
  db: NodePgDatabase,
  namespaceId: string,
  conversionId: string,
  values: ConversionUpdate,
): Promise<void> {
  await withNamespace(db, namespaceId, (tx) =>
    tx
      .update(schema.conversions)
      .set({ ...values, updatedAt: sql`now()` })
      .where(and(eq(schema.conversions.namespaceId, namespaceId), eq(schema.conversions.id, conversionId))),
  );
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
      .limit(1);
    if (row === undefined || row.status === "done" || row.status === "failed") return { kind: "skip" };
    if (row.status === "running") return { kind: "interrupted" };
    await tx
      .update(schema.conversions)
      .set({ status: "running", updatedAt: sql`now()` })
      .where(and(eq(schema.conversions.namespaceId, namespaceId), eq(schema.conversions.id, conversionId)));
    return { kind: "claimed", row };
  });
}

/** Stops a conversion with `error`, and nothing else recorded: the pipeline never got as far as replying. */
async function failConversion(
  db: NodePgDatabase,
  namespaceId: string,
  conversionId: string,
  error: string,
): Promise<void> {
  await setConversion(db, namespaceId, conversionId, { status: "failed", error });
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
  if (started.kind === "interrupted") {
    await failConversion(db, namespaceId, conversionId, "conversion was interrupted");
    return;
  }
  const row = started.row;

  try {
    const ref = await getRef(db, namespaceId, row.ref);
    const head = ref === undefined ? undefined : await getVersion(db, namespaceId, ref.target);
    if (ref === undefined || head === undefined) {
      await failConversion(db, namespaceId, conversionId, "no such recipe");
      return;
    }
    if (head.implementation.maturity !== "L0") {
      await failConversion(db, namespaceId, conversionId, "not an L0 recipe");
      return;
    }

    const sourceRow = await sourceRowOf(db, namespaceId, row.ref);
    if (sourceRow === undefined) {
      await failConversion(db, namespaceId, conversionId, "no source text");
      return;
    }
    const source = conversionSourceOf(sourceRow, head.implementation, SourceBody.parse(sourceRow.body));
    const knownProducts = await knownProductsOf(db, namespaceId);

    const model = options.complete(namespaceId, row.model);
    // Before each model call, mark the running row as still heard from, so an interruption can be told from work in progress.
    const complete: Complete = async (messages) => {
      await setConversion(db, namespaceId, conversionId, {});
      return model(messages);
    };
    const conversion = await convert(source, { complete, knownProducts });

    const failures = conversion.failures.map(({ stage, problems }) => ({ stage, problems: [...problems] }));
    const [implementation] = conversion.bundle?.implementations ?? [];
    if (conversion.bundle === undefined || implementation === undefined) {
      await setConversion(db, namespaceId, conversionId, {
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
    const stored = await putVersion(db, namespaceId, versionId(draft), draft);
    if (!stored.ok) throw new Error("stored Version id disagrees with its body");

    const products = conversion.bundle.products ?? [];
    if (products.length > 0) {
      await withNamespace(db, namespaceId, (tx) =>
        tx
          .insert(schema.products)
          .values(products.map((product) => ({ namespaceId, id: product.id, body: product })))
          .onConflictDoNothing(),
      );
    }

    const draftRef = `draft/${row.ref}`;
    const held = await getRef(db, namespaceId, draftRef);
    const moved = await moveRef(db, namespaceId, { name: draftRef, expected: held?.target ?? null, target: stored.id });
    if (!moved.ok) throw new Error("draft ref did not move");

    await setConversion(db, namespaceId, conversionId, {
      status: "done",
      draft: stored.id,
      warnings: [...conversion.warnings],
      failures,
    });
  } catch (error) {
    if (error instanceof LlmCapExceededError) {
      await failConversion(db, namespaceId, conversionId, "the monthly LLM cap is spent");
      return;
    }
    await failConversion(db, namespaceId, conversionId, "conversion failed");
    throw error;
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
      .limit(1);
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

// The draft routes: a household reads the draft Version a conversion left on `draft/<ref>` beside the source
// text it converts, and rejects it. Accepting needs no route of its own: the client saves the draft with
// `POST /api/v1/recipes/{ref}/versions`. Every read and write runs inside `withNamespace`, so a household sees
// only its own refs, Versions, and sources.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import { Ref, type Version } from "@honestonions/recipe-schema";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { AppEnv } from "../context.ts";
import { getRef, getVersion } from "../objects.ts";
import { problem, problemResponses } from "../problems.ts";
import { householdOf, RecipeVersionSchema } from "./library.ts";

/** What a source row's body holds that a reviewer reads: where it came from, its ingredient lines, and its directions. */
const SourceBody = z.object({
  source: z.object({ url: z.string().optional() }),
  ingredients: z.array(z.string()),
  directions: z.array(z.string()),
});

export const RecipeDraftSchema = z
  .object({
    ref: z.string().openapi({ description: "The recipe the draft waits on." }),
    target: z.string().openapi({ description: "The recipe's head id, which the draft's first parent is." }),
    draft: z.string().openapi({ description: "The draft Version's id." }),
    version: RecipeVersionSchema,
    source: z.object({
      id: z.string().openapi({ description: "The household's source row for the recipe, `src-…`." }),
      url: z.string().nullable().openapi({ description: "The URL the source came from, when it states one." }),
      ingredients: z.array(z.string()).openapi({ description: "The source's ingredient lines as written." }),
      directions: z.array(z.string()).openapi({ description: "The source's directions as written." }),
    }),
  })
  .openapi("RecipeDraft", { description: "The draft Version waiting for review, and the source text it converts." });

// The ref rule comes from the schema, so an invalid name is refused with a pointer to `/path/ref`.
const RefParams = z.object({ ref: Ref.shape.name });

export const getRecipeDraft = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}/draft",
  operationId: "getRecipeDraft",
  tags: ["library"],
  summary: "The draft awaiting review",
  description: "The draft Version waiting on `draft/<ref>` for the recipe's head, and the source text it converts.",
  request: { params: RefParams },
  responses: {
    200: {
      description: "The pending draft and the source text it converts.",
      content: { "application/json": { schema: RecipeDraftSchema } },
    },
    ...problemResponses,
  },
});

export const rejectRecipeDraft = createRoute({
  method: "delete",
  path: "/api/v1/recipes/{ref}/draft",
  operationId: "rejectRecipeDraft",
  tags: ["library"],
  summary: "Reject the draft awaiting review",
  description:
    "Removes the draft waiting on `draft/<ref>`, leaving the recipe's head where it is; the draft Version stays stored.",
  request: { params: RefParams },
  responses: { 204: { description: "The draft was rejected." }, ...problemResponses },
});

/** A pending draft: the recipe ref, the head it waits on, the draft Version's id, and that Version. */
interface PendingDraft {
  ref: string;
  target: string;
  draft: string;
  version: Version;
}

/** The draft waiting on `name`, or `undefined` when the household holds none or the recipe has moved past it. */
async function pendingDraftOf(
  db: NodePgDatabase,
  namespaceId: string,
  name: string,
): Promise<PendingDraft | undefined> {
  const ref = await getRef(db, namespaceId, name);
  const draftRef = ref === undefined ? undefined : await getRef(db, namespaceId, `draft/${name}`);
  if (ref === undefined || draftRef === undefined) return undefined;
  const version = await getVersion(db, namespaceId, draftRef.target);
  // A draft is pending only while it was made from the head the recipe still has.
  if (version === undefined || version.parents[0] !== ref.target) return undefined;
  return { ref: ref.name, target: ref.target, draft: draftRef.target, version };
}

/** The household's source text for `name` as a reviewer reads it, or `undefined` when it holds no row. */
async function reviewSourceOf(
  db: NodePgDatabase,
  namespaceId: string,
  name: string,
): Promise<{ id: string; url: string | null; ingredients: string[]; directions: string[] } | undefined> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ id: schema.sources.id, body: schema.sources.body })
      .from(schema.sources)
      .where(and(eq(schema.sources.namespaceId, namespaceId), eq(schema.sources.ref, name)))
      .limit(1),
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  const body = SourceBody.parse(row.body);
  return {
    id: row.id,
    url: body.source.url ?? null,
    ingredients: [...body.ingredients],
    directions: [...body.directions],
  };
}

/**
 * Adds the two draft routes and their operations. The paths are registered rather than passed to `app.openapi`
 * because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerDrafts(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(getRecipeDraft);
  app.openAPIRegistry.registerPath(rejectRecipeDraft);

  app.get("/api/v1/recipes/:ref/draft", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const pending = await pendingDraftOf(db, householdId, c.req.param("ref"));
    if (pending === undefined) return problem(c, "not-found");
    const source = await reviewSourceOf(db, householdId, pending.ref);
    if (source === undefined) return problem(c, "not-found");
    return c.json({
      ref: pending.ref,
      target: pending.target,
      draft: pending.draft,
      version: pending.version,
      source,
    });
  });

  app.delete("/api/v1/recipes/:ref/draft", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const pending = await pendingDraftOf(db, householdId, c.req.param("ref"));
    if (pending === undefined) return problem(c, "not-found");
    // Only the draft ref goes: the Version object is never deleted, and the recipe's ref stays on its head.
    const deleted = await withNamespace(db, householdId, (tx) =>
      tx
        .delete(schema.refs)
        .where(and(eq(schema.refs.namespaceId, householdId), eq(schema.refs.name, `draft/${pending.ref}`)))
        .returning({ name: schema.refs.name }),
    );
    if (deleted.length === 0) return problem(c, "not-found");
    return c.body(null, 204);
  });
}

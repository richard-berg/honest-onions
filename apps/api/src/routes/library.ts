// The household's library: its recipes by ref, the Version each head points at, saving a new Version onto
// that head by compare-and-swap, and a recipe's history along its first parents. Every read runs inside
// `withNamespace`, so a household sees only its own refs and objects.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import { MaturityLevel, Ref, Version, versionId } from "@honestonions/recipe-schema";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import type { AppEnv } from "../context.ts";
import { getRef, getVersion, listRefs, moveRef, putVersion } from "../objects.ts";
import { problem, problemResponses, toValidationErrors } from "../problems.ts";
import { membershipOf } from "./household.ts";

/**
 * A Version as the document shows it: an opaque object, because a client only stores one and passes it back.
 * The handlers validate it with `Version` from recipe-schema.
 */
export const RecipeVersionSchema = z
  .record(z.string(), z.unknown())
  .openapi("RecipeVersion", { description: "One immutable recipe Version, as stored." });

export const LibraryEntrySchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    seq: z.number().int(),
    title: z.string().openapi({ description: "The Implementation's name, or its id without one." }),
    maturity: MaturityLevel.nullable(),
    updatedAt: z.string().openapi({ description: "When the ref last moved, as an ISO string." }),
  })
  .openapi("LibraryEntry", { description: "One recipe the household holds." });

export const LibrarySchema = z
  .object({ recipes: z.array(LibraryEntrySchema) })
  .openapi("Library", { description: "The household's recipes, ordered by ref." });

export const RecipeSchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    seq: z.number().int(),
    updatedAt: z.string(),
    version: RecipeVersionSchema,
  })
  .openapi("Recipe", { description: "A recipe's head: its ref, the Version it names, and that Version itself." });

export const SavedVersionSchema = z
  .object({ id: z.string(), seq: z.number().int() })
  .openapi("SavedVersion", { description: "A stored Version's content id and the ref's new seq." });

export const RecipeHistorySchema = z
  .object({ versions: z.array(z.object({ id: z.string(), version: RecipeVersionSchema })) })
  .openapi("RecipeHistory", { description: "A recipe's Version chain from the head along `parents[0]`." });

// The ref rule comes from the schema, so an invalid name is refused with a pointer to `/path/ref`.
const RefParams = z.object({ ref: Ref.shape.name });
const ObjectIdParams = z.object({ id: z.string() });

export const listLibrary = createRoute({
  method: "get",
  path: "/api/v1/library",
  operationId: "listLibrary",
  tags: ["library"],
  summary: "The household's recipes",
  description: "Every recipe the household holds, by ref, with its title, maturity, and when it last moved.",
  responses: {
    200: {
      description: "The household's recipes, ordered by ref.",
      content: { "application/json": { schema: LibrarySchema } },
    },
    ...problemResponses,
  },
});

export const getRecipe = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}",
  operationId: "getRecipe",
  tags: ["library"],
  summary: "One recipe",
  description: "A recipe's head and the Version it names.",
  request: { params: RefParams },
  responses: {
    200: { description: "The recipe's head.", content: { "application/json": { schema: RecipeSchema } } },
    ...problemResponses,
  },
});

export const getObject = createRoute({
  method: "get",
  path: "/api/v1/objects/{id}",
  operationId: "getObject",
  tags: ["library"],
  summary: "One stored Version",
  description: "A Version the household holds, by its content id.",
  request: { params: ObjectIdParams },
  responses: {
    200: { description: "The Version.", content: { "application/json": { schema: RecipeVersionSchema } } },
    ...problemResponses,
  },
});

export const saveRecipeVersion = createRoute({
  method: "post",
  path: "/api/v1/recipes/{ref}/versions",
  operationId: "saveRecipeVersion",
  tags: ["library"],
  summary: "Save a new Version",
  description:
    "Stores the Version and moves its recipe's ref from `parents[0]` to it, so of two saves from one head exactly one wins.",
  request: {
    params: RefParams,
    body: { required: true, content: { "application/json": { schema: RecipeVersionSchema } } },
  },
  responses: {
    201: {
      description: "The stored Version and the ref's new seq.",
      content: { "application/json": { schema: SavedVersionSchema } },
    },
    ...problemResponses,
  },
});

export const getRecipeHistory = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}/history",
  operationId: "getRecipeHistory",
  tags: ["library"],
  summary: "A recipe's history",
  description: "The recipe's Version chain, newest first, from the head along `parents[0]` to the first Version.",
  request: { params: RefParams },
  responses: {
    200: {
      description: "The Version chain, newest first.",
      content: { "application/json": { schema: RecipeHistorySchema } },
    },
    ...problemResponses,
  },
});

/** The caller's household id, or the problem response that answers instead. */
export async function householdOf(c: Context<AppEnv>, db: NodePgDatabase): Promise<string | Response> {
  const user = c.var.ctx.user;
  if (user === undefined) return problem(c, "unauthorized");
  const membership = await membershipOf(db, user.id);
  if (membership === undefined) return problem(c, "not-found");
  return membership.householdId;
}

/** When the namespace's ref last moved, or `undefined` when it holds no such ref. */
async function refUpdatedAt(db: NodePgDatabase, namespaceId: string, name: string): Promise<Date | undefined> {
  const rows = await withNamespace(db, namespaceId, (tx) =>
    tx
      .select({ updatedAt: schema.refs.updatedAt })
      .from(schema.refs)
      .where(and(eq(schema.refs.namespaceId, namespaceId), eq(schema.refs.name, name)))
      .limit(1),
  );
  return rows[0]?.updatedAt;
}

/**
 * Adds the five library routes and their operations. The paths are registered rather than passed to
 * `app.openapi` because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerLibrary(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(listLibrary);
  app.openAPIRegistry.registerPath(getRecipe);
  app.openAPIRegistry.registerPath(getObject);
  app.openAPIRegistry.registerPath(saveRecipeVersion);
  app.openAPIRegistry.registerPath(getRecipeHistory);

  app.get("/api/v1/library", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const held = await listRefs(db, householdId);
    return c.json({
      recipes: held.map(({ ref, version, updatedAt }) => ({
        ref: ref.name,
        target: ref.target,
        seq: ref.seq,
        title: version.implementation.name ?? version.implementation.id,
        maturity: version.implementation.maturity ?? null,
        updatedAt: updatedAt.toISOString(),
      })),
    });
  });

  app.get("/api/v1/recipes/:ref", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const version = await getVersion(db, householdId, ref.target);
    const updatedAt = await refUpdatedAt(db, householdId, ref.name);
    if (version === undefined || updatedAt === undefined) return problem(c, "not-found");
    return c.json({
      ref: ref.name,
      target: ref.target,
      seq: ref.seq,
      updatedAt: updatedAt.toISOString(),
      version,
    });
  });

  app.get("/api/v1/objects/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const version = await getVersion(db, householdId, c.req.param("id"));
    if (version === undefined) return problem(c, "not-found");
    return c.json(version);
  });

  app.post("/api/v1/recipes/:ref/versions", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") return problem(c, "unsupported-media-type");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return problem(c, "malformed-request");
    }

    const params = RefParams.safeParse({ ref: c.req.param("ref") });
    if (!params.success) return problem(c, "validation-failed", { errors: toValidationErrors("param", params.error) });

    const parsed = Version.safeParse(body);
    if (!parsed.success) {
      // One error per pointer: Zod reports a bad type and a bad length for one wrong field.
      const errors = toValidationErrors("json", parsed.error).filter(
        (error, index, all) => all.findIndex((other) => other.pointer === error.pointer) === index,
      );
      return problem(c, "validation-failed", { errors });
    }
    const version = parsed.data;

    const mergeParent = version.parents[1];
    if (mergeParent !== undefined && (await getVersion(db, householdId, mergeParent)) === undefined) {
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/parents/1", code: "custom" }] });
    }

    const id = versionId(version);
    await putVersion(db, householdId, id, version);
    const moved = await moveRef(db, householdId, {
      name: params.data.ref,
      expected: version.parents[0] ?? null,
      target: id,
    });
    if (!moved.ok) return moved.reason === "conflict" ? problem(c, "conflict") : problem(c, "internal-error");
    return c.json({ id, seq: moved.seq }, 201);
  });

  app.get("/api/v1/recipes/:ref/history", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const versions: { id: string; version: Version }[] = [];
    let id: string | undefined = ref.target;
    while (id !== undefined) {
      const version = await getVersion(db, householdId, id);
      if (version === undefined) break;
      versions.push({ id, version });
      id = version.parents[0];
    }
    return c.json({ versions });
  });
}

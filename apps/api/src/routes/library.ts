// The household's library: its recipes by ref, the Version each head points at, saving a new Version onto
// that head by compare-and-swap, and a recipe's history along its first parents. Every read runs inside
// `withNamespace`, so a household sees only its own refs and objects.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import { expand, productName } from "@honestonions/engines/core";
import { renderExpansion, renderImplementation } from "@honestonions/engines/render";
import { shoppingList } from "@honestonions/engines/scale";
import { MaturityLevel, Ref, Version, parseQuantity, versionId } from "@honestonions/recipe-schema";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import type { AppEnv } from "../context.ts";
import { getRef, getVersion, listRefs, moveRef, putVersion } from "../objects.ts";
import {
  PROBLEM_CONTENT_TYPE,
  PROBLEM_TYPE_BASE,
  problem,
  problemResponses,
  problemTypes,
  toValidationErrors,
} from "../problems.ts";
import { loadRecipe } from "../recipes.ts";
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

export const RecipeViewSchema = z
  .object({
    ref: z.string(),
    target: z.string(),
    title: z.string().openapi({ description: "The Implementation's name, or its id without one." }),
    maturity: MaturityLevel.nullable(),
    params: z.array(
      z.object({
        name: z.string(),
        kind: z.string().openapi({ description: "The schema's param kind: state, quantity, or scale." }),
        default: z.string(),
        value: z.string().openapi({ description: "The query's value for the param, else its default." }),
      }),
    ),
    choices: z.array(
      z.object({
        path: z.string(),
        options: z.array(z.string()),
        option: z.string(),
        by: z.string().openapi({ description: "Who resolved it: parent, cook, preference, or default." }),
      }),
    ),
    card: z.string().openapi({ description: "The recipe as written." }),
    expanded: z
      .string()
      .nullable()
      .openapi({ description: "The expansion at the params and choices, or null for L0." }),
    shopping: z.array(
      z.object({
        product: z.string(),
        name: z.string(),
        totals: z.array(z.string()),
        unquantified: z.array(z.string()),
      }),
    ),
    issues: z.array(z.string()),
  })
  .openapi("RecipeView", {
    description: "A recipe's head: the card, the expansion at chosen params and choices, and the shopping list.",
  });

const ViewQuery = z.object({
  param: z.array(z.string()).optional(),
  choose: z.array(z.string()).optional(),
});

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

export const viewRecipe = createRoute({
  method: "get",
  path: "/api/v1/recipes/{ref}/view",
  operationId: "viewRecipe",
  tags: ["library"],
  summary: "One recipe, as a cook sees it",
  description:
    "A recipe's head: the card as written, the expansion at the given params and choices, and its shopping list. `param` and `choose` are repeatable, each `name=value` or `path=option`.",
  request: { params: RefParams, query: ViewQuery },
  responses: {
    200: { description: "The recipe's view.", content: { "application/json": { schema: RecipeViewSchema } } },
    ...problemResponses,
  },
});

/**
 * A query entry that doesn't parse is a 400: the request is malformed before any stored value is consulted.
 * `problem()` fixes one status per slug, so this problem is built here with the same type, title, and shape.
 */
function queryProblem(c: Context<AppEnv>, key: "param" | "choose"): Response {
  const { title } = problemTypes["validation-failed"];
  const body = {
    type: `${PROBLEM_TYPE_BASE}validation-failed`,
    title,
    status: 400,
    instance: `urn:uuid:${c.var.ctx.requestId}`,
    errors: [{ pointer: `/query/${key}`, code: "custom" }],
  };
  return c.body(JSON.stringify(body), 400, { "Content-Type": PROBLEM_CONTENT_TYPE });
}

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
  app.openAPIRegistry.registerPath(viewRecipe);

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

  app.get("/api/v1/recipes/:ref/view", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const ref = await getRef(db, householdId, c.req.param("ref"));
    if (ref === undefined) return problem(c, "not-found");
    const loaded = await loadRecipe(db, householdId, ref.target);
    if (loaded === undefined) return problem(c, "not-found");
    const implementation = loaded.version.implementation;

    const queries = c.req.queries();
    const values: Record<string, string> = {};
    for (const entry of queries["param"] ?? []) {
      const at = entry.indexOf("=");
      if (at < 0) return queryProblem(c, "param");
      const name = entry.slice(0, at);
      const param = Object.hasOwn(implementation.params, name) ? implementation.params[name] : undefined;
      if (param === undefined) return queryProblem(c, "param");
      const value = entry.slice(at + 1);
      // A quantity or scale param must parse as a canonical quantity; a state param is any string.
      if (param.kind !== "state") {
        try {
          parseQuantity(value);
        } catch {
          return queryProblem(c, "param");
        }
      }
      values[name] = value;
    }
    const choose: Record<string, string> = {};
    for (const entry of queries["choose"] ?? []) {
      const at = entry.indexOf("=");
      if (at < 0) return queryProblem(c, "choose");
      // A path or option that doesn't exist is not an error: `expand` reports it as an issue.
      choose[entry.slice(0, at)] = entry.slice(at + 1);
    }

    const params = Object.entries(implementation.params).map(([name, param]) => ({
      name,
      kind: param.kind,
      default: param.default,
      value: values[name] ?? param.default,
    }));
    // An L0 raw import has no structured nodes, so its card is all there is to show.
    const expansion =
      implementation.maturity === "L0" ? undefined : expand(loaded.library, loaded.root, { params: values, choose });
    return c.json({
      ref: ref.name,
      target: ref.target,
      title: implementation.name ?? implementation.id,
      maturity: implementation.maturity ?? null,
      params,
      choices: (expansion?.decisions ?? []).map((decision) => ({
        path: decision.path,
        options: [...decision.options],
        option: decision.option,
        by: decision.by,
      })),
      card: renderImplementation(implementation, loaded.library),
      expanded: expansion === undefined ? null : renderExpansion(expansion, loaded.library),
      shopping:
        expansion === undefined
          ? []
          : shoppingList(expansion, loaded.library).lines.map((line) => ({
              product: line.product,
              name: productName(loaded.library, line.product),
              totals: [...line.totals],
              unquantified: line.unquantified.map((part) => part.text),
            })),
      issues: [...loaded.issues, ...(expansion?.issues ?? [])],
    });
  });
}

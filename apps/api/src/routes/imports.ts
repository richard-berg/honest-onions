// The import routes: an upload that queues a Paprika import, a URL that queues a page import, and their
// progress. The jobs are in ../imports.ts; every namespaced read and write runs inside `withNamespace`, so a
// household sees only its own imports.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { enqueueJob, schema, withNamespace } from "@honestonions/db";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { AppEnv } from "../context.ts";
import { problem, problemResponses } from "../problems.ts";
import { householdOf } from "./library.ts";

export const ImportStatusSchema = z.enum(["queued", "running", "done", "failed"]).openapi("ImportStatus", {
  description: "What an import is doing.",
});

export const ImportFailureSchema = z
  .object({
    index: z.number().int().openapi({ description: "The recipe's place among the archive's entries." }),
    name: z.string().optional().openapi({ description: "The recipe's name, when the archive gave one." }),
    reason: z.string().openapi({ description: "Why the recipe couldn't be converted." }),
  })
  .openapi("ImportFailure", { description: "One recipe an import couldn't convert." });

export const ImportRecipeSchema = z
  .object({
    ref: z.string().openapi({ description: "The ref that now names the imported recipe." }),
    title: z.string().openapi({ description: "The recipe's title." }),
  })
  .openapi("ImportRecipe", { description: "One recipe an import added." });

export const ImportSchema = z
  .object({
    id: z.string(),
    status: ImportStatusSchema,
    total: z.number().int().nullable().openapi({ description: "How many recipes the archive held." }),
    imported: z.number().int(),
    duplicates: z.number().int().openapi({ description: "Recipes already held, and so not imported again." }),
    failures: z.array(ImportFailureSchema),
    recipes: z.array(ImportRecipeSchema).openapi({ description: "The recipes the import added." }),
    error: z.string().nullable().openapi({ description: "Why the whole import failed, when it did." }),
  })
  .openapi("Import", { description: "One upload and what the job did with it." });

export const CreatedImportSchema = z
  .object({ id: z.string() })
  .openapi("CreatedImport", { description: "A queued import's id." });

/** The upload's one field: the household's `.paprikarecipes` archive. */
export const ImportUploadSchema = z
  .object({
    file: z.string().openapi({ type: "string", format: "binary", description: "A Paprika `.paprikarecipes` archive." }),
  })
  .openapi("ImportUpload");

/** A URL import's one field: the public page the household wants read. */
export const UrlImportSchema = z
  .object({
    url: z.string().openapi({ format: "uri", description: "A public web page whose JSON-LD holds a Recipe." }),
  })
  .openapi("UrlImport");

export const createImport = createRoute({
  method: "post",
  path: "/api/v1/imports",
  operationId: "createImport",
  tags: ["imports"],
  summary: "Import a Paprika archive",
  description: "Queues a Paprika export for import, one L0 recipe per entry, and returns the import's id.",
  request: {
    body: { required: true, content: { "multipart/form-data": { schema: ImportUploadSchema } } },
  },
  responses: {
    202: {
      description: "The queued import.",
      content: { "application/json": { schema: CreatedImportSchema } },
    },
    ...problemResponses,
  },
});

export const createUrlImport = createRoute({
  method: "post",
  path: "/api/v1/imports/url",
  operationId: "createUrlImport",
  tags: ["imports"],
  summary: "Import a recipe from a web page",
  description:
    "Queues a fetch of one public web page, whose JSON-LD Recipe becomes an L0 recipe, and returns the import's id.",
  request: {
    body: { required: true, content: { "application/json": { schema: UrlImportSchema } } },
  },
  responses: {
    202: {
      description: "The queued import.",
      content: { "application/json": { schema: CreatedImportSchema } },
    },
    ...problemResponses,
  },
});

const ImportIdParams = z.object({ id: z.string() });

export const getImport = createRoute({
  method: "get",
  path: "/api/v1/imports/{id}",
  operationId: "getImport",
  tags: ["imports"],
  summary: "An import's progress",
  description: "What an import has done so far: its status, totals, and each recipe it couldn't convert.",
  request: { params: ImportIdParams },
  responses: {
    200: { description: "The import.", content: { "application/json": { schema: ImportSchema } } },
    ...problemResponses,
  },
});

/** The upload's bytes as base64 text, so the queued row is all the job needs. */
function archiveOf(file: File): Promise<string> {
  return file.arrayBuffer().then((bytes) => Buffer.from(bytes).toString("base64"));
}

/** The page's normalized URL when a household may have it read, else `undefined`. */
function pageUrlOf(body: unknown): string | undefined {
  const parsed = UrlImportSchema.safeParse(body);
  if (!parsed.success) return undefined;
  let url: URL;
  try {
    url = new URL(parsed.data.url);
  } catch {
    return undefined;
  }
  const page = (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "";
  return page ? url.href : undefined;
}

/**
 * Adds the two import routes and their operations. The paths are registered rather than passed to
 * `app.openapi` because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerImports(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(createImport);
  app.openAPIRegistry.registerPath(createUrlImport);
  app.openAPIRegistry.registerPath(getImport);

  app.post("/api/v1/imports", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;

    const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "multipart/form-data") return problem(c, "unsupported-media-type");

    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return problem(c, "malformed-request");
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/file", code: "custom" }] });
    }

    const archive = await archiveOf(file);
    const id = await withNamespace(db, householdId, async (tx) => {
      const [row] = await tx
        .insert(schema.imports)
        .values({ namespaceId: householdId, status: "queued", archive })
        .returning({ id: schema.imports.id });
      if (row === undefined) throw new Error("import was not stored");
      await enqueueJob(tx, "import.paprika", { namespaceId: householdId, importId: row.id });
      return row.id;
    });
    return c.json({ id }, 202);
  });

  app.post("/api/v1/imports/url", async (c) => {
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
    const url = pageUrlOf(body);
    if (url === undefined) {
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/url", code: "custom" }] });
    }

    const id = await withNamespace(db, householdId, async (tx) => {
      const [row] = await tx
        .insert(schema.imports)
        .values({ namespaceId: householdId, status: "queued" })
        .returning({ id: schema.imports.id });
      if (row === undefined) throw new Error("import was not stored");
      await enqueueJob(tx, "import.url", { namespaceId: householdId, importId: row.id, url });
      return row.id;
    });
    return c.json({ id }, 202);
  });

  app.get("/api/v1/imports/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const id = c.req.param("id");
    // A non-uuid id never reaches Postgres, where it would be a type error rather than a missing row.
    if (!z.uuid().safeParse(id).success) return problem(c, "not-found");
    const [row] = await withNamespace(db, householdId, (tx) =>
      tx
        .select({
          id: schema.imports.id,
          status: schema.imports.status,
          total: schema.imports.total,
          imported: schema.imports.imported,
          duplicates: schema.imports.duplicates,
          failures: schema.imports.failures,
          recipes: schema.imports.recipes,
          error: schema.imports.error,
        })
        .from(schema.imports)
        .where(and(eq(schema.imports.namespaceId, householdId), eq(schema.imports.id, id)))
        .limit(1),
    );
    if (row === undefined) return problem(c, "not-found");
    return c.json(row);
  });
}

// The conversion routes: a household queues converting one of its L0 recipes into a draft L2 Version for review,
// and reads what the job did with it. The job is in ../conversion.ts; the GET's read runs inside `withNamespace`,
// so a household sees only its own conversions.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { AppEnv } from "../context.ts";
import { queueConversion } from "../conversion.ts";
import { getRef, getVersion } from "../objects.ts";
import { problem, problemResponses } from "../problems.ts";
import { householdOf } from "./library.ts";

/** One reply that failed the pipeline's checks: the stage it answered, and what was wrong with it. */
const ConversionFailureSchema = z.object({
  stage: z.enum(["build", "infer"]).openapi({ description: "The pipeline stage whose reply failed the checks." }),
  problems: z.array(z.string()).openapi({ description: "What about the reply did not match the checks." }),
});

export const ConversionSchema = z
  .object({
    id: z.string(),
    ref: z.string().openapi({ description: "The recipe ref the conversion reads." }),
    model: z.string().openapi({ description: "The `provider:model` id the conversion asks." }),
    status: z.enum(["queued", "running", "done", "failed"]).openapi({ description: "What the conversion is doing." }),
    draft: z.string().nullable().openapi({ description: "The draft Version's id, once the job stored one." }),
    error: z.string().nullable().openapi({ description: "Why the conversion stopped, when it did." }),
    warnings: z.array(z.string()).openapi({ description: "What the recipe lint said about the draft." }),
    failures: z.array(ConversionFailureSchema).openapi({ description: "Each reply that failed the checks." }),
  })
  .openapi("Conversion", { description: "One conversion of an L0 recipe, and what the job did with it." });

export const CreatedConversionSchema = z
  .object({ id: z.string() })
  .openapi("CreatedConversion", { description: "A queued conversion's id." });

/** The queue request's one field: the household's ref for the L0 recipe. */
const CreateConversionBody = z.object({
  ref: z.string().openapi({ description: "The ref that names the household's L0 recipe." }),
});

export const createConversion = createRoute({
  method: "post",
  path: "/api/v1/conversions",
  operationId: "createConversion",
  tags: ["conversions"],
  summary: "Convert a recipe to a draft",
  description:
    "Queues converting one of the household's L0 recipes into a draft L2 Version on `draft/<ref>`, for review.",
  request: {
    body: { required: true, content: { "application/json": { schema: CreateConversionBody } } },
  },
  responses: {
    202: {
      description: "The queued conversion.",
      content: { "application/json": { schema: CreatedConversionSchema } },
    },
    ...problemResponses,
  },
});

const ConversionIdParams = z.object({ id: z.string() });

export const getConversion = createRoute({
  method: "get",
  path: "/api/v1/conversions/{id}",
  operationId: "getConversion",
  tags: ["conversions"],
  summary: "A conversion's progress",
  description: "What a conversion has done so far: its status, the draft it stored, and what failed its checks.",
  request: { params: ConversionIdParams },
  responses: {
    200: { description: "The conversion.", content: { "application/json": { schema: ConversionSchema } } },
    ...problemResponses,
  },
});

/**
 * Adds the two conversion routes and their operations. `model` is the `provider:model` id the process queues on;
 * without it every queue request is a conflict. The paths are registered rather than passed to `app.openapi`
 * because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerConversions(app: OpenAPIHono<AppEnv>, db: NodePgDatabase, model: string | undefined): void {
  app.openAPIRegistry.registerPath(createConversion);
  app.openAPIRegistry.registerPath(getConversion);

  app.post("/api/v1/conversions", async (c) => {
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
    const request = CreateConversionBody.safeParse(body);
    if (!request.success) {
      return problem(c, "validation-failed", { errors: [{ pointer: "/body/ref", code: "custom" }] });
    }

    if (model === undefined) return problem(c, "conflict", { detail: "no conversion model is configured" });

    const ref = await getRef(db, householdId, request.data.ref);
    const head = ref === undefined ? undefined : await getVersion(db, householdId, ref.target);
    if (head === undefined) return problem(c, "not-found");
    // Only a raw import is converted: anything else is already structured, or is a draft waiting for a reviewer.
    if (head.implementation.maturity !== "L0") return problem(c, "conflict");

    const queued = await queueConversion(db, householdId, { ref: request.data.ref, model });
    return c.json(queued, 202);
  });

  app.get("/api/v1/conversions/:id", async (c) => {
    const householdId = await householdOf(c, db);
    if (typeof householdId !== "string") return householdId;
    const id = c.req.param("id");
    // A non-uuid id never reaches Postgres, where it would be a type error rather than a missing row.
    if (!z.uuid().safeParse(id).success) return problem(c, "not-found");
    const [row] = await withNamespace(db, householdId, (tx) =>
      tx
        .select({
          id: schema.conversions.id,
          ref: schema.conversions.ref,
          model: schema.conversions.model,
          status: schema.conversions.status,
          draft: schema.conversions.draft,
          error: schema.conversions.error,
          warnings: schema.conversions.warnings,
          failures: schema.conversions.failures,
        })
        .from(schema.conversions)
        .where(and(eq(schema.conversions.namespaceId, householdId), eq(schema.conversions.id, id)))
        .limit(1),
    );
    if (row === undefined) return problem(c, "not-found");
    return c.json(row);
  });
}

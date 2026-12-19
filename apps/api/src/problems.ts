// RFC 9457 problem responses, copied from Tactus and trimmed. No `detail` or `message` ever echoes input.
import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { ZodError } from "zod";
import type { AppEnv } from "./context.ts";

/** The one source of each problem type's slug, status, and title. Clients localize from `type`, not `title`. */
export const problemTypes = {
  "malformed-request": { status: 400, title: "Malformed request" },
  unauthorized: { status: 401, title: "Unauthorized" },
  forbidden: { status: 403, title: "Forbidden" },
  "not-found": { status: 404, title: "Not found" },
  conflict: { status: 409, title: "Conflict" },
  "payload-too-large": { status: 413, title: "Payload too large" },
  "unsupported-media-type": { status: 415, title: "Unsupported media type" },
  "validation-failed": { status: 422, title: "Validation failed" },
  "internal-error": { status: 500, title: "Internal error" },
} as const;

export type ProblemSlug = keyof typeof problemTypes;

export const PROBLEM_TYPE_BASE = "https://honestonions.org/problems/";
export const PROBLEM_CONTENT_TYPE = "application/problem+json";

export const ValidationErrorSchema = z.object({
  pointer: z.string().openapi({ description: "RFC 6901 pointer under /body, /query, /path, or /headers." }),
  code: z.string().openapi({ description: "The Zod issue code, e.g. invalid_type." }),
});

export const ProblemSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string().optional(),
    instance: z.string().openapi({ description: "urn:uuid:<request id>, as in X-Request-Id." }),
    errors: z.array(ValidationErrorSchema).optional(),
  })
  .openapi("Problem");

export type Problem = z.infer<typeof ProblemSchema>;
export type ValidationError = z.infer<typeof ValidationErrorSchema>;

const problemContent = { [PROBLEM_CONTENT_TYPE]: { schema: ProblemSchema } } as const;

/** Spread into every route's `responses`, so each operation documents its problem responses. */
export const problemResponses = {
  "4XX": { description: "Client error", content: problemContent },
  "5XX": { description: "Server error", content: problemContent },
} as const;

/** The problem response for the current request. */
export function problem(
  c: Context<AppEnv>,
  slug: ProblemSlug,
  extra: { detail?: string; errors?: ValidationError[] } = {},
): Response {
  const { status, title } = problemTypes[slug];
  const body: Problem = {
    type: `${PROBLEM_TYPE_BASE}${slug}`,
    title,
    status,
    instance: `urn:uuid:${c.var.ctx.requestId}`,
    ...extra,
  };
  return c.body(JSON.stringify(body), status, { "Content-Type": PROBLEM_CONTENT_TYPE });
}

const LOCATIONS: Readonly<Record<string, string>> = {
  json: "body",
  form: "body",
  query: "query",
  param: "path",
  header: "headers",
  cookie: "cookies",
};

/** A Zod error from a validator target as pointers and codes, never input values. */
export function toValidationErrors(target: string, error: ZodError): ValidationError[] {
  const root = `/${LOCATIONS[target] ?? target}`;
  return error.issues.map((issue) => ({
    pointer: root + issue.path.map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`).join(""),
    code: issue.code,
  }));
}

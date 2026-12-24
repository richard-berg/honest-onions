// Shared request helpers: reading a JSON body, and naming a refused body field or the caller's household.
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import type { AppEnv } from "./context.ts";
import { problem } from "./problems.ts";
import { membershipOf } from "./routes/household.ts";

/** A request's JSON body, or the problem response that answers instead of one. */
export async function jsonOf(c: Context<AppEnv>): Promise<{ body: unknown } | Response> {
  const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return problem(c, "unsupported-media-type");
  try {
    return { body: await c.req.json() };
  } catch {
    return problem(c, "malformed-request");
  }
}

/** A 422 naming one body field, in the shape a Zod failure would have. */
export function invalidField(c: Context<AppEnv>, field: string): Response {
  return problem(c, "validation-failed", { errors: [{ pointer: `/body/${field}`, code: "custom" }] });
}

/** The caller's household id, or the problem response that answers instead. */
export async function householdOf(c: Context<AppEnv>, db: NodePgDatabase): Promise<string | Response> {
  const user = c.var.ctx.user;
  if (user === undefined) return problem(c, "unauthorized");
  const membership = await membershipOf(db, user.id);
  if (membership === undefined) return problem(c, "not-found");
  return membership.householdId;
}

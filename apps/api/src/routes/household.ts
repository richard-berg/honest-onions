// A household and its invites, as the caller sees them. The caller's `member` row names its household, the
// way `session` names its user, and every household read runs inside `withNamespace`.
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { schema, withNamespace } from "@honestonions/db";
import { asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createInvite } from "../auth.ts";
import type { AppEnv } from "../context.ts";
import { problem, problemResponses } from "../problems.ts";

/** An invite expires a week after it is made. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const MemberRoleSchema = z.enum(["owner", "cook"]).openapi("MemberRole", {
  description: "What a member may do: an owner invites, a cook does not.",
});

export const MemberSchema = z
  .object({ userId: z.string(), name: z.string(), email: z.string(), role: MemberRoleSchema })
  .openapi("Member", { description: "One person in a household." });

export const HouseholdSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    role: MemberRoleSchema,
    members: z.array(MemberSchema),
  })
  .openapi("Household", { description: "A household, its members by email, and the caller's role." });

export const HouseholdInviteSchema = z
  .object({ token: z.string(), expiresAt: z.string() })
  .openapi("HouseholdInvite", { description: "A single-use sign-up invite that joins the household as a cook." });

export const getHousehold = createRoute({
  method: "get",
  path: "/api/v1/household",
  operationId: "getHousehold",
  tags: ["household"],
  summary: "The caller's household",
  description: "The household the caller belongs to, its members ordered by email, and the caller's role.",
  responses: {
    200: { description: "The household.", content: { "application/json": { schema: HouseholdSchema } } },
    ...problemResponses,
  },
});

export const createHouseholdInvite = createRoute({
  method: "post",
  path: "/api/v1/household/invites",
  operationId: "createHouseholdInvite",
  tags: ["household"],
  summary: "Invite a cook",
  description: "An owner's single-use invite; the person who uses it joins the household as a cook.",
  responses: {
    201: {
      description: "The new invite and when it expires.",
      content: { "application/json": { schema: HouseholdInviteSchema } },
    },
    ...problemResponses,
  },
});

/** The caller's household and role, or `undefined` when they are in no household. */
export async function membershipOf(db: NodePgDatabase, userId: string) {
  const [membership] = await db
    .select({ householdId: schema.member.householdId, role: schema.member.role })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .limit(1);
  return membership;
}

/**
 * Adds `GET /api/v1/household` and `POST /api/v1/household/invites` and their operations. The paths are
 * registered rather than passed to `app.openapi` because a problem response is a plain `Response`, which the
 * typed handler there refuses.
 */
export function registerHousehold(app: OpenAPIHono<AppEnv>, db: NodePgDatabase): void {
  app.openAPIRegistry.registerPath(getHousehold);
  app.openAPIRegistry.registerPath(createHouseholdInvite);

  app.get("/api/v1/household", async (c) => {
    const user = c.var.ctx.user;
    if (user === undefined) return problem(c, "unauthorized");
    const membership = await membershipOf(db, user.id);
    if (membership === undefined) return problem(c, "not-found");
    const [home] = await withNamespace(db, membership.householdId, (tx) =>
      tx
        .select({ id: schema.household.namespaceId, name: schema.household.name })
        .from(schema.household)
        .where(eq(schema.household.namespaceId, membership.householdId))
        .limit(1),
    );
    if (home === undefined) return problem(c, "not-found");
    const members = await db
      .select({
        userId: schema.member.userId,
        name: schema.user.name,
        email: schema.user.email,
        role: schema.member.role,
      })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(eq(schema.member.householdId, membership.householdId))
      .orderBy(asc(schema.user.email));
    return c.json({ id: home.id, name: home.name, role: membership.role, members });
  });

  app.post("/api/v1/household/invites", async (c) => {
    const user = c.var.ctx.user;
    if (user === undefined) return problem(c, "unauthorized");
    const membership = await membershipOf(db, user.id);
    if (membership === undefined) return problem(c, "not-found");
    if (membership.role !== "owner") return problem(c, "forbidden");
    const expiresAt = new Date(Date.now() + WEEK_MS);
    const token = await createInvite(db, { expiresAt, householdId: membership.householdId, role: "cook" });
    return c.json({ token, expiresAt: expiresAt.toISOString() }, 201);
  });
}

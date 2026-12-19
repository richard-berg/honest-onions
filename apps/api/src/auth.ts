// Better Auth, mounted inside the API: email and password only, sessions in Postgres, sign-up by invite.
import { createHash, randomBytes } from "node:crypto";
import { schema } from "@honestonions/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

/** The SHA-256 of an invite token, in hex: the only form `invite.token_hash` holds. */
function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Spends a single-use invite: one `UPDATE … RETURNING` decides the race, so exactly one caller wins. */
async function spendInvite(db: NodePgDatabase, token: string): Promise<boolean> {
  const spent = await db
    .update(schema.invite)
    .set({ usedAt: sql<Date>`now()` })
    .where(
      and(
        eq(schema.invite.tokenHash, tokenHash(token)),
        isNull(schema.invite.usedAt),
        gt(schema.invite.expiresAt, sql<Date>`now()`),
      ),
    )
    .returning({ tokenHash: schema.invite.tokenHash });
  return spent.length === 1;
}

/** The `invite` field of a request body, or `undefined` when the body has none. */
function inviteOf(context: unknown): string | undefined {
  if (typeof context !== "object" || context === null || !("body" in context)) return undefined;
  const body = context.body;
  if (typeof body !== "object" || body === null || !("invite" in body)) return undefined;
  return typeof body.invite === "string" ? body.invite : undefined;
}

/**
 * Writes a single-use invite and returns its raw token. Only its SHA-256, in hex, is stored in
 * `invite.token_hash`. An invite with a `householdId` joins the person who uses it as `role` (a cook by
 * default); one without joins them to no household.
 */
export async function createInvite(
  db: NodePgDatabase,
  options: { expiresAt: Date; householdId?: string; role?: "owner" | "cook" },
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(schema.invite).values({
    tokenHash: tokenHash(token),
    expiresAt: options.expiresAt,
    householdId: options.householdId ?? null,
    role: options.role ?? "cook",
  });
  return token;
}

/** The invite a request names, with its household and role, or `undefined` when it names none. */
async function inviteOfRequest(
  db: NodePgDatabase,
  context: unknown,
): Promise<{ householdId: string | null; role: "owner" | "cook" } | undefined> {
  const token = inviteOf(context);
  if (token === undefined) return undefined;
  const [invite] = await db
    .select({ householdId: schema.invite.householdId, role: schema.invite.role })
    .from(schema.invite)
    .where(eq(schema.invite.tokenHash, tokenHash(token)))
    .limit(1);
  return invite;
}

/**
 * Better Auth over the Drizzle adapter. An invite is spent when the user is about to be created, which is
 * after the email and password checks: a sign-up those refuse leaves the invite usable.
 */
export function createAuth(options: { db: NodePgDatabase; secret: string; baseURL: string }) {
  const { db, secret, baseURL } = options;
  return betterAuth({
    database: drizzleAdapter(db, { provider: "pg", schema }),
    secret,
    baseURL,
    emailAndPassword: { enabled: true },
    session: { expiresIn: 60 * 60 * 24 * 90 },
    user: {
      validateUserInfo: async (_data, context) => {
        const token = inviteOf(context);
        if (token === undefined || !(await spendInvite(db, token))) return { error: "invite-required" };
        return undefined;
      },
    },
    databaseHooks: {
      user: {
        create: {
          // The invite this request spent says which household the new member joins, and as what.
          after: async (created, context) => {
            const invite = await inviteOfRequest(db, context);
            if (invite === undefined || invite.householdId === null) return;
            await db
              .insert(schema.member)
              .values({ userId: created.id, householdId: invite.householdId, role: invite.role });
          },
        },
      },
    },
  });
}

/** What `createAuth` returns: its `handler` serves `/api/auth/*` and its `api` reads sessions. */
export type Auth = ReturnType<typeof createAuth>;

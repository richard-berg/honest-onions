// Better Auth, mounted inside the API: email and password only, sessions in Postgres, sign-up by invite.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { schema } from "@honestonions/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

/** The database operations sign-up uses, shared by the pool and its transaction. */
type SqlDb = Pick<NodePgDatabase, "update" | "select" | "insert">;

/** The SHA-256 of an invite token, in hex: the only form `invite.token_hash` holds. */
function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Spends a single-use invite: one `UPDATE … RETURNING` decides the race, so exactly one caller wins. */
async function spendInvite(db: SqlDb, token: string): Promise<boolean> {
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
  db: SqlDb,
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
 * Better Auth over the Drizzle adapter, with every sign-up write in one transaction: spending the invite,
 * creating the user and account, creating the session, and joining the invite's household. The invite is
 * spent after the email and password checks, so a sign-up those refuse leaves it usable too.
 */
export function createAuth(options: { db: NodePgDatabase; secret: string; baseURL: string }) {
  const { db, secret, baseURL } = options;
  // The adapter's transaction, so the invite spend and household membership join Better Auth's own writes.
  const transaction = new AsyncLocalStorage<SqlDb>();
  const activeDb = (): SqlDb => transaction.getStore() ?? db;
  // The adapter calls its database for reads and outside a transaction; sign-up writes go through transaction().
  const transactionalDb = {
    get _() {
      return db._;
    },
    get query() {
      return db.query;
    },
    transaction: <T>(work: (tx: SqlDb) => Promise<T>): Promise<T> =>
      db.transaction((tx) => transaction.run(tx, () => work(tx))),
    insert: <TTable extends Parameters<NodePgDatabase["insert"]>[0]>(table: TTable) => db.insert(table),
    update: <TTable extends Parameters<NodePgDatabase["update"]>[0]>(table: TTable) => db.update(table),
    delete: <TTable extends Parameters<NodePgDatabase["delete"]>[0]>(table: TTable) => db.delete(table),
    select: (fields?: Parameters<NodePgDatabase["select"]>[0]) =>
      fields === undefined ? db.select() : db.select(fields),
  };
  return betterAuth({
    database: drizzleAdapter(transactionalDb, { provider: "pg", schema, transaction: true }),
    secret,
    baseURL,
    emailAndPassword: { enabled: true },
    session: { expiresIn: 60 * 60 * 24 * 90 },
    user: {
      validateUserInfo: async (_data, context) => {
        const token = inviteOf(context);
        if (token === undefined || !(await spendInvite(activeDb(), token))) return { error: "invite-required" };
        return undefined;
      },
    },
    databaseHooks: {
      account: {
        create: {
          // The invite this request spent says which household the new member joins, and as what.
          before: async (account, context) => {
            const invite = await inviteOfRequest(activeDb(), context);
            if (invite === undefined || invite.householdId === null) return;
            await activeDb()
              .insert(schema.member)
              .values({ userId: account.userId, householdId: invite.householdId, role: invite.role });
          },
        },
      },
    },
  });
}

/** What `createAuth` returns: its `handler` serves `/api/auth/*` and its `api` reads sessions. */
export type Auth = ReturnType<typeof createAuth>;

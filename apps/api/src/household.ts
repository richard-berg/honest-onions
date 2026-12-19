// Households (ADR-001): a namespace with a name, whose primary key is the namespace's id. Creating one, and
// seeding the operator's for local development, both live here; the HTTP routes are in routes/household.ts.
import { randomUUID } from "node:crypto";
import { schema, withNamespace } from "@honestonions/db";
import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createInvite } from "./auth.ts";

/**
 * Creates a namespace and its household in one transaction, and returns the household id (the namespace's).
 * The household insert runs inside `withNamespace`, because row-level security refuses it otherwise.
 */
export async function createHousehold(db: NodePgDatabase, name: string): Promise<string> {
  const id = randomUUID();
  await withNamespace(db, id, async (tx) => {
    await tx.insert(schema.namespace).values({ id, kind: "household" });
    await tx.insert(schema.household).values({ namespaceId: id, name });
  });
  return id;
}

/**
 * Seeds the operator's household for local development: it reuses the one household that exists, or creates
 * it, and returns an owner invite unless it already has an owner. It never makes a second household.
 */
export async function seedHousehold(
  db: NodePgDatabase,
  options: { name: string; expiresAt: Date },
): Promise<{ householdId: string; token: string | undefined }> {
  const [existing] = await db
    .select({ id: schema.namespace.id })
    .from(schema.namespace)
    .where(eq(schema.namespace.kind, "household"))
    .orderBy(asc(schema.namespace.createdAt))
    .limit(1);
  const householdId = existing?.id ?? (await createHousehold(db, options.name));
  const owners = await db
    .select({ userId: schema.member.userId })
    .from(schema.member)
    .where(and(eq(schema.member.householdId, householdId), eq(schema.member.role, "owner")))
    .limit(1);
  if (owners.length > 0) return { householdId, token: undefined };
  const token = await createInvite(db, { expiresAt: options.expiresAt, householdId, role: "owner" });
  return { householdId, token };
}

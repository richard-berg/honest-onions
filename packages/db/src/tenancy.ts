// Namespaces are tenants (ADR-001): a row of a namespace is visible only inside `withNamespace()`, which
// Postgres enforces with row-level security. App code still filters by namespace itself (RLS plus app checks).
import { sql } from "drizzle-orm";
import type { NodePgDatabase, NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import { pgPolicy, uuid, type PgDatabase } from "drizzle-orm/pg-core";

/** A Drizzle database or transaction. */
export type Database = PgDatabase<NodePgQueryResultHKT>;

type Transaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/** The column every namespaced table has: `namespace_id uuid not null`. */
export const namespaceId = () => uuid("namespace_id").notNull();

/** The policy name the conventions test requires on every table with a `namespace_id`. */
export const TENANT_POLICY = "tenant_isolation";

const tenantCheck = sql`namespace_id = hon_namespace_id()`;

/** The row-level security policy of a namespaced table. */
export const tenantPolicy = () => pgPolicy(TENANT_POLICY, { using: tenantCheck, withCheck: tenantCheck });

/**
 * Runs `work` in a transaction that sees (and can write) only `namespace`'s rows. The setting is local to the
 * transaction, so a pooled connection carries nothing over.
 */
export function withNamespace<T>(
  db: NodePgDatabase,
  namespace: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('hon.namespace_id', ${namespace}, true)`);
    return work(tx);
  });
}

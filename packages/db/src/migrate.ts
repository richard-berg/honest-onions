import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as applyMigrations } from "drizzle-orm/node-postgres/migrator";
import { runMigrations as migrateWorker } from "graphile-worker";
import { Client } from "pg";
import { quietLogger, WORKER_SCHEMA } from "./jobs.ts";

const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * Brings the database up to date. `connectionString` must log in as `hon_migrator`. graphile-worker's schema
 * comes first, so a migration can refer to it; then what Postgres gives PUBLIC there is revoked.
 */
export async function migrate(connectionString: string): Promise<void> {
  await migrateWorker({ connectionString, schema: WORKER_SCHEMA, logger: quietLogger });
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(`revoke all on all routines in schema ${WORKER_SCHEMA} from public`);
    await applyMigrations(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await client.end();
  }
}

// One-time, by hand, before the first deploy (docs/runbook.md): creates the app's two roles and the database
// the migrator owns, the same shape the tests use. Safe to run again; it resets the two passwords.
import { Client, escapeIdentifier } from "pg";
import { bootstrapRoles, ROLES } from "./roles.ts";

/** A required environment variable, named in the error when it is missing. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} must be set`);
  return value;
}

const database = required("DATABASE_NAME");
const passwords = { app: required("APP_DB_PASSWORD"), migrator: required("MIGRATOR_DB_PASSWORD") };
const admin = new Client({ connectionString: required("OWNER_DATABASE_URL") });
await admin.connect();
try {
  await bootstrapRoles(admin, passwords);
  // A managed Postgres's owner is no superuser: it must be able to act as the migrator to give it a database.
  await admin.query(`grant ${ROLES.migrator} to current_user with set true`);
  const { rowCount } = await admin.query("select from pg_database where datname = $1", [database]);
  if (rowCount === 0) {
    await admin.query(`create database ${escapeIdentifier(database)} owner ${ROLES.migrator}`);
  }
} finally {
  await admin.end();
}
process.stdout.write(`${JSON.stringify({ level: "info", msg: "roles and database ready" })}\n`);

// Seeds the operator's household for local development (`pnpm db:seed`): prints its id, and an owner invite
// unless it already has an owner.
import { drizzle } from "drizzle-orm/node-postgres";
import { seedHousehold } from "./household.ts";

/** An owner invite lives a week. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** A required environment variable, named in the error when it is missing. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} must be set`);
  return value;
}

const db = drizzle(required("DATABASE_URL"));
const name = process.env["HOUSEHOLD_NAME"] ?? "Home";
const { householdId, token } = await seedHousehold(db, { name, expiresAt: new Date(Date.now() + WEEK_MS) });
process.stdout.write(`household ${householdId}\n`);
process.stdout.write(token === undefined ? "an owner already exists; no invite made\n" : `owner invite ${token}\n`);
await db.$client.end();

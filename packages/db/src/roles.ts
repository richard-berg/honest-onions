// Copied from Tactus packages/db/src/roles.ts (AGPL-3.0), cut down: see THIRD_PARTY.md.
import { escapeLiteral, type ClientBase } from "pg";

/** The Postgres roles: the migrator owns the schema; the app owns nothing and is subject to row-level security. */
export const ROLES = { app: "hon_app", migrator: "hon_migrator" } as const;

/**
 * Creates `hon_app` and `hon_migrator`, or resets their passwords if they exist. Run it as an admin before
 * `migrate()`. It's idempotent. A new role has no special attribute (no SUPERUSER, BYPASSRLS, or CREATEDB).
 */
export async function bootstrapRoles(admin: ClientBase, passwords: { app: string; migrator: string }): Promise<void> {
  for (const key of ["migrator", "app"] as const) {
    const role = ROLES[key];
    if (passwords[key] === "") throw new Error(`bootstrapRoles(): the password of ${role} is empty`);
    const { rowCount } = await admin.query("select from pg_roles where rolname = $1", [role]);
    const verb = rowCount === 0 ? "CREATE" : "ALTER";
    await admin.query(`${verb} ROLE ${role} WITH LOGIN PASSWORD ${escapeLiteral(passwords[key])}`);
  }
}

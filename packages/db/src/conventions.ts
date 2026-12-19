// The database's conventions, checked against a migrated database by test/conventions.test.ts.
// Copied from Tactus packages/db/src/rls.ts (AGPL-3.0), cut down: see THIRD_PARTY.md.
import type { ClientBase } from "pg";
import { ROLES } from "./roles.ts";
import { TENANT_POLICY } from "./tenancy.ts";

const TENANT_EXPRESSION = "(namespace_id = hon_namespace_id())";

interface TenantTable {
  table: string;
  enabled: boolean;
  forced: boolean;
  policies: { name: string; permissive: boolean; command: string; using: string | null; check: string | null }[];
}

async function rlsProblems(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query<TenantTable>(
    `select c.oid::regclass::text as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
       coalesce((select json_agg(json_build_object('name', p.polname, 'permissive', p.polpermissive,
           'command', p.polcmd, 'using', pg_get_expr(p.polqual, p.polrelid),
           'check', pg_get_expr(p.polwithcheck, p.polrelid)))
         from pg_policy p where p.polrelid = c.oid), '[]') as policies
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and exists (select from pg_attribute a
                   where a.attrelid = c.oid and a.attname = 'namespace_id' and not a.attisdropped)
     order by 1`,
  );
  return rows.flatMap(({ table, enabled, forced, policies }) => {
    const problems: string[] = [];
    if (!enabled) problems.push("row-level security is not enabled");
    if (!forced) problems.push("row-level security is not forced (ALTER TABLE … FORCE ROW LEVEL SECURITY)");
    const tenant = policies.find((p) => p.name === TENANT_POLICY);
    if (!tenant) problems.push(`policy ${TENANT_POLICY} is missing`);
    else if (tenant.command !== "*" || tenant.using !== TENANT_EXPRESSION || tenant.check !== TENANT_EXPRESSION)
      problems.push(`policy ${TENANT_POLICY} must be the one tenantPolicy() makes`);
    for (const p of policies)
      if (p.name !== TENANT_POLICY && p.permissive)
        problems.push(`permissive policy ${p.name} widens ${TENANT_POLICY}; make it restrictive`);
    return problems.map((problem) => `${table}: ${problem}`);
  });
}

/**
 * Returns one message per broken convention; an empty array means the database conforms:
 *   - every table with a `namespace_id` has row-level security enabled, forced, and the tenant policy;
 *   - the app role can't TRUNCATE (which ignores row-level security) and owns nothing;
 *   - every timestamp column is `timestamptz`.
 */
export async function checkConventions(client: ClientBase): Promise<string[]> {
  const others = await client.query<{ problem: string }>(
    `select c.oid::regclass::text || ': ' || $1 || ' has TRUNCATE' as problem
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and has_table_privilege($1, c.oid, 'TRUNCATE')
     union all
     select c.oid::regclass::text || ': owned by ' || $1
       from pg_class c join pg_roles r on r.oid = c.relowner where r.rolname = $1
     union all
     select table_name || '.' || column_name || ': use timestamptz, not timestamp'
       from information_schema.columns
       where table_schema = 'public' and data_type = 'timestamp without time zone'
     order by 1`,
    [ROLES.app],
  );
  return [...(await rlsProblems(client)), ...others.rows.map((r) => r.problem)];
}

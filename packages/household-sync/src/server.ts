// The server half: one request pushes a device's queued edits and pulls what changed since its cursor, in one
// transaction under row-level security. Household state is read and written here, never by the device.
import { withNamespace } from "@honestonions/db";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { applyOp, type Fields, type Op, type Row } from "./ops.ts";
import type { Changes } from "./replica.ts";

const TABLES = ["household_sync_clock", "household_sync_rows", "household_sync_ops"];

/** The prototype's tables, run as the schema's owner. A product would make them with a migration. */
export const SCHEMA_SQL = `
  create table household_sync_clock (namespace_id uuid primary key, seq integer not null);
  create table household_sync_rows (
    namespace_id uuid not null, kind text not null, row_id uuid not null,
    fields jsonb not null, deleted boolean not null, seq integer not null,
    primary key (namespace_id, kind, row_id));
  create table household_sync_ops (namespace_id uuid not null, op_id uuid not null, primary key (namespace_id, op_id));
  ${TABLES.map(
    (table) => `
  alter table ${table} enable row level security;
  alter table ${table} force row level security;
  create policy tenant_isolation on ${table}
    using (namespace_id = hon_namespace_id()) with check (namespace_id = hon_namespace_id());`,
  ).join("")}
`;

type StoredRow = { kind: string; row_id: string; fields: Fields; deleted: boolean };

const toRow = (stored: StoredRow): Row => ({
  kind: stored.kind,
  rowId: stored.row_id,
  fields: stored.fields,
  deleted: stored.deleted,
});

/**
 * Applies `ops` in order, each at most once however often it is resent, and returns every row changed after
 * `cursor`. The household's clock row stays locked until commit, so sequence numbers become visible in order
 * and a cursor never skips a slower writer's rows.
 */
export function sync(
  db: NodePgDatabase,
  household: string,
  request: { readonly cursor: number; readonly ops: readonly Op[] },
): Promise<Changes> {
  return withNamespace(db, household, async (tx) => {
    const clock = await tx.execute<{ seq: number }>(sql`
      insert into household_sync_clock as c (namespace_id, seq) values (${household}, 0)
      on conflict (namespace_id) do update set seq = c.seq
      returning seq`);
    let seq = clock.rows[0]?.seq;
    if (seq === undefined) throw new Error("the household's clock was not stored");

    for (const op of request.ops) {
      const fresh = await tx.execute(sql`
        insert into household_sync_ops (namespace_id, op_id) values (${household}, ${op.opId})
        on conflict do nothing returning op_id`);
      if (fresh.rows.length === 0) continue;

      const stored = await tx.execute<StoredRow>(sql`
        select kind, row_id, fields, deleted from household_sync_rows
        where namespace_id = ${household} and kind = ${op.kind} and row_id = ${op.rowId}`);
      const before = stored.rows[0] === undefined ? undefined : toRow(stored.rows[0]);
      const after = applyOp(before, op);
      if (after === before) continue;

      seq += 1;
      await tx.execute(sql`
        insert into household_sync_rows (namespace_id, kind, row_id, fields, deleted, seq)
        values (${household}, ${op.kind}, ${op.rowId}, ${JSON.stringify(after.fields)}::jsonb, ${after.deleted}, ${seq})
        on conflict (namespace_id, kind, row_id)
        do update set fields = excluded.fields, deleted = excluded.deleted, seq = excluded.seq`);
    }

    await tx.execute(sql`update household_sync_clock set seq = ${seq} where namespace_id = ${household}`);
    const changed = await tx.execute<StoredRow>(sql`
      select kind, row_id, fields, deleted from household_sync_rows
      where namespace_id = ${household} and seq > ${request.cursor}
      order by seq`);
    return { cursor: seq, rows: changed.rows.map(toRow) };
  });
}

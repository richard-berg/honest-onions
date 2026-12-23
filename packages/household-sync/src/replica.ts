// A device's copy of the household's state: what the server has confirmed, plus a queue of its own edits the
// server has not yet seen. Pure; a real client would persist it in SQLite.
import { applyOp, rowKey, type Op, type Row } from "./ops.ts";

export interface Replica {
  /** The server's sequence number this replica is complete up to. */
  readonly cursor: number;
  readonly confirmed: ReadonlyMap<string, Row>;
  readonly pending: readonly Op[];
}

/** What a sync returns: every row changed since the cursor sent, and the cursor to send next. */
export interface Changes {
  readonly cursor: number;
  readonly rows: readonly Row[];
}

export const emptyReplica: Replica = { cursor: 0, confirmed: new Map(), pending: [] };

/** Queues an edit. It shows at once, whether or not the device is online. */
export function edit(replica: Replica, op: Op): Replica {
  return { ...replica, pending: [...replica.pending, op] };
}

/**
 * Takes a sync's answer: the server's rows replace the confirmed ones, and the edits that were sent leave the
 * queue. Edits made while the request was in flight stay queued, on top of the new rows.
 */
export function receive(replica: Replica, sent: readonly Op[], changes: Changes): Replica {
  const done = new Set(sent.map((op) => op.opId));
  const confirmed = new Map(replica.confirmed);
  for (const row of changes.rows) confirmed.set(rowKey(row.kind, row.rowId), row);
  return { cursor: changes.cursor, confirmed, pending: replica.pending.filter((op) => !done.has(op.opId)) };
}

/** The live rows of one kind, as the device shows them, ordered by row id. */
export function view(replica: Replica, kind: string): Row[] {
  const rows = new Map(replica.confirmed);
  for (const op of replica.pending) {
    const key = rowKey(op.kind, op.rowId);
    rows.set(key, applyOp(rows.get(key), op));
  }
  return [...rows.values()]
    .filter((row) => row.kind === kind && !row.deleted)
    .sort((a, b) => (a.rowId < b.rowId ? -1 : a.rowId > b.rowId ? 1 : 0));
}

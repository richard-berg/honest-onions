// The merge rule, shared by the server and every device: an operation changes only the fields it names, the
// last one the server receives wins a field, and a delete wins over any edit.

/** A field's value. A list is one field per entry (`source:<id>`), so that concurrent additions both survive. */
export type Value = string | boolean | null;

export type Fields = Readonly<Record<string, Value>>;

/** One edit a device made. `opId` and `rowId` are uuids the device chose, so it can edit offline. */
export type Op =
  | {
      readonly type: "put";
      readonly opId: string;
      readonly kind: string;
      readonly rowId: string;
      readonly fields: Fields;
    }
  | { readonly type: "delete"; readonly opId: string; readonly kind: string; readonly rowId: string };

/** A row of any kind of household state. A deleted row is kept as a marker, so a late edit can't revive it. */
export interface Row {
  readonly kind: string;
  readonly rowId: string;
  readonly fields: Fields;
  readonly deleted: boolean;
}

/** The key a replica holds a row under. */
export const rowKey = (kind: string, rowId: string): string => `${kind}/${rowId}`;

/** The row after `op`. A put on a missing row creates it; anything on a deleted row changes nothing. */
export function applyOp(row: Row | undefined, op: Op): Row {
  if (row?.deleted) return row;
  const { kind, rowId } = op;
  if (op.type === "delete") return { kind, rowId, fields: {}, deleted: true };
  return { kind, rowId, fields: { ...row?.fields, ...op.fields }, deleted: false };
}

import { describe, expect, test } from "vitest";
import { applyOp, edit, emptyReplica, receive, view, type Op, type Row } from "../src/index.ts";

const put = (opId: string, fields: Record<string, string | boolean>): Op => ({
  type: "put",
  opId,
  kind: "grocery",
  rowId: "milk",
  fields,
});

describe("applyOp", () => {
  test("a put changes only the fields it names", () => {
    const row = applyOp(applyOp(undefined, put("1", { text: "milk", checked: false })), put("2", { checked: true }));
    expect(row.fields).toEqual({ text: "milk", checked: true });
  });

  test("a delete wins over a later edit", () => {
    const gone = applyOp(undefined, { type: "delete", opId: "1", kind: "grocery", rowId: "milk" });
    expect(applyOp(gone, put("2", { text: "oat milk" }))).toBe(gone);
  });
});

describe("replica", () => {
  test("an edit made while a sync is in flight stays queued, on top of the server's rows", () => {
    const sent = put("1", { text: "milk" });
    const inFlight = edit(edit(emptyReplica, sent), put("2", { checked: true }));
    const server: Row = { kind: "grocery", rowId: "milk", fields: { text: "milk", checked: false }, deleted: false };

    const after = receive(inFlight, [sent], { cursor: 1, rows: [server] });

    expect(after.pending.map((op) => op.opId)).toEqual(["2"]);
    expect(view(after, "grocery")[0]?.fields).toEqual({ text: "milk", checked: true });
  });
});

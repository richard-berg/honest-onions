import { randomUUID } from "node:crypto";
import { schema, withNamespace } from "@honestonions/db";
import { sync } from "@honestonions/household-sync";
import { Version, versionId } from "@honestonions/recipe-schema";
import { eq, sql } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { moveRef, putVersion } from "../src/objects.ts";
import {
  assignments,
  batchHouseholds,
  changes,
  checked,
  first,
  liner,
  recipe,
  serveBy,
  stock,
} from "./cook-batch-fixture.ts";
import { startTestServer, type TestServer } from "./grocery-fixture.ts";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
  return () => server.stop();
}, 60_000);

async function setup() {
  const household = await batchHouseholds(await server.freshDatabase());
  const { send, items } = household;
  const add = async (cook: string) => {
    const res = await send("POST", "/grocery/from-cook", { cook });
    expect(res.status).toBe(201);
    return ((await res.json()) as { ids: string[] }).ids;
  };
  const liners = async () => (await items()).filter((item) => item.product === liner);
  return { ...household, add, liners };
}

test("pins each Cook addition through edits, checks and offline merges, then spends stock once", async () => {
  const { db, mine, theirs, start, confirm, send, add, liners, items } = await setup();
  const kitchenRevision = await confirm();
  const cook = await start();
  const path = "/cooks/" + cook + "/batches";
  const saved = await checked(await send("PUT", path, changes(null)));
  await confirm(kitchenRevision);
  expect((await send("POST", "/grocery/from-cook", { cook }, theirs.session)).status).toBe(404);
  expect((await send("POST", "/grocery/from-cook", { cook, ...changes(null) })).status).toBe(422);

  const ids = await add(cook);
  const [line] = await liners();
  expect(line).toEqual({
    id: expect.any(String),
    product: liner,
    text: "Liner",
    checked: false,
    recipes: ["portion"],
    totals: ["3 liners"],
    unquantified: [],
  });
  const id = line!.id;
  expect(ids).toContain(id);
  expect(await items(theirs.session)).toEqual([]);
  const stored = await sync(db, mine.id, { cursor: 0, ops: [] });
  expect(JSON.stringify(stored.rows)).not.toMatch(/private|nominal|equipment|kitchenRevision/);
  expect(JSON.stringify(stored.rows.find((row) => row.fields.product === stock))).not.toContain("assignments");

  const larger = assignments.slice(0, 2).map((item) => ({ ...item, usableCapacity: "2 L" }));
  const updated = await checked(await send("PUT", path, changes(saved.revision, larger)));
  expect(await liners()).toEqual([line]);
  expect((await send("PATCH", "/grocery/" + id, { checked: true })).status).toBe(204);
  await add(cook);
  await add(cook);
  await checked(await send("PUT", path, { expected: updated.revision, operations: [] }));
  expect(await liners()).toMatchObject([
    { id, checked: true, totals: ["3 liners"] },
    { checked: false, totals: ["4 liners"] },
  ]);

  const op = { type: "put", kind: "grocery", rowId: id, opId: randomUUID(), fields: { checked: false } };
  const forged = { ...op, fields: { checked: false, [`batches:${cook}:${saved.revision}`]: "[]" } };
  expect((await send("POST", "/grocery/sync", { ...mine.scope, cursor: 0, ops: [forged] })).status).toBe(422);
  const exchange = () => send("POST", "/grocery/sync", { ...mine.scope, cursor: 0, ops: [op] });
  const synced = await exchange();
  expect(synced.status).toBe(200);
  const { rows } = (await synced.json()) as { rows: { rowId: string; fields: unknown }[] };
  expect(rows).toHaveLength(3);
  expect(rows.find((row) => row.rowId === id)?.fields).toEqual({ text: "Liner", checked: false });
  expect(rows.filter((row) => row.rowId !== id).map((row) => row.fields)).toEqual([
    { text: "Stock", checked: false },
    {},
  ]);
  expect((await exchange()).status).toBe(200);
  expect(await liners()).toEqual([{ ...line, totals: ["7 liners"] }]);
  // Three additions, but only two distinct saved operation lists on this row.
  const merged = await sync(db, mine.id, { cursor: 0, ops: [] });
  const fields = merged.rows.find((row) => row.rowId === id)!.fields;
  expect(Object.keys(fields).filter((key) => key.startsWith("source:"))).toHaveLength(3);
  expect(
    Object.keys(fields)
      .filter((key) => key.startsWith("batches:"))
      .sort(),
  ).toEqual([`batches:${cook}:${saved.revision}`, `batches:${cook}:${updated.revision}`].sort());
  const preview = await send("POST", "/grocery/preview", { stock: [{ id, qty: "2 {liner}" }] });
  expect(await preview.json()).toEqual({
    items: [{ id, totals: ["5 liners"], unquantified: [], used: ["2 liners"], surplus: [] }],
  });
  expect(await liners()).toEqual([{ ...line, totals: ["7 liners"] }]);
});

test("checks equipment in the Cook's own pinned Version even after a different recipe adds liners first", async () => {
  const { start, confirm, send, addRecipe, add, liners, db, mine } = await setup();
  await confirm();
  const cook = await start("include", "2 L");
  await checked(await send("PUT", "/cooks/" + cook + "/batches", changes(null, assignments.slice(0, 2))));
  const next = Version.parse({
    ...recipe,
    parents: [versionId(recipe)],
    implementation: {
      id: "portion",
      params: {},
      produces: [{ port: "out", product: liner }],
      nodes: [{ kind: "input", id: "liner", product: liner, qty: "1 {liner}" }],
      outputs: { out: { from: "liner" } },
    },
  });
  const target = versionId(next);
  expect(await putVersion(db, mine.id, target, next)).toMatchObject({ ok: true });
  expect(await moveRef(db, mine.id, { name: "portion", expected: versionId(recipe), target })).toMatchObject({
    ok: true,
  });
  await addRecipe("portion");
  await add(cook);
  expect(await liners()).toMatchObject([{ totals: ["3 liners"], unquantified: [] }]);
});

test("omitted steps add no liners and unresolved sources of the same Version stay separate from resolved ones", async () => {
  const { start, confirm, send, addRecipe, add, liners, mine, db } = await setup();
  await confirm();
  await add(await start("omit"));
  expect(await liners()).toEqual([]);
  const cook = await start();
  const path = "/cooks/" + cook + "/batches";
  await addRecipe("portion", { params: { volume: "21/10 L" }, choose: { packing: "include" } });
  const missing = await checked(
    await send("PUT", path, changes(null, [{ batch: 1, row: first.row, unit: first.unit }])),
  );
  await add(cook);
  await checked(await send("PUT", path, changes(missing.revision)));
  await add(cook);
  const [line] = await liners();
  expect(line).toMatchObject({
    totals: ["3 liners"],
    unquantified: [
      expect.stringMatching(/1 liner per vessel batch.*total unknown/),
      expect.stringContaining("usable fill limit"),
    ],
  });
  const preview = await send("POST", "/grocery/preview", { stock: [{ id: line!.id, qty: "5 {liner}" }] });
  expect(await preview.json()).toMatchObject({
    items: [{ totals: [], used: ["3 liners"], unquantified: line!.unquantified }],
  });

  // No provenance for the equipment means even a previously complete selection is unconfirmed.
  await withNamespace(db, mine.id, (tx) =>
    tx
      .update(schema.cooks)
      .set({ timeline: sql`${schema.cooks.timeline} - 'kitchenRevision'` })
      .where(eq(schema.cooks.id, cook)),
  );
  expect(await liners()).toMatchObject([
    {
      totals: [],
      unquantified: [
        expect.any(String),
        expect.stringContaining("confirmed equipment"),
        expect.stringContaining("confirmed equipment"),
      ],
    },
  ]);
});

test("grocery gaps explain incomparable quantities and missing assignments without showing the private selections", async () => {
  const { start, confirm, send, add, liners } = await setup();
  await confirm();
  const mass = await start();
  const short = await start();
  const measured = await checked(
    await send("PUT", "/cooks/" + mass + "/batches", changes(null, [{ ...first, usableCapacity: "543 g" }])),
  );
  const partial = await checked(await send("PUT", "/cooks/" + short + "/batches", changes(null, [first])));
  expect(measured.operations).toMatchObject([{ issues: [expect.stringContaining("543 g")] }]);
  expect(partial.operations).toMatchObject([{ issues: [expect.stringContaining("expected 3")] }]);
  await add(mass);
  await add(short);
  const [line] = await liners();
  expect(line).toMatchObject({
    totals: [],
    unquantified: [expect.stringContaining("not comparable"), expect.stringContaining("assignment per batch")],
  });
  const preview = await send("POST", "/grocery/preview", { stock: [{ id: line!.id, qty: "5 {liner}" }] });
  expect(await preview.json()).toMatchObject({ items: [{ totals: [], used: [], unquantified: line!.unquantified }] });
  expect(JSON.stringify(line)).not.toMatch(/543 g|expected 3|received 1|private|usableCapacity/);
});

test("a selected zero draw creates no grocery item for the per-batch requirement", async () => {
  const { store, send, add, items } = await setup();
  const nodes = recipe.implementation.nodes.map((node) =>
    node.kind === "op" ? { ...node, in: [{ from: "stock", qty: "0 L" }, "liner"] } : node,
  );
  await store("empty", Version.parse({ ...recipe, implementation: { ...recipe.implementation, nodes } }));
  const created = await send("POST", "/cooks", { ref: "empty", serveBy, choose: { packing: "include" } });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const saved = await checked(await send("PUT", "/cooks/" + id + "/batches", changes(null, [])));
  expect(saved.operations).toMatchObject([{ issues: [] }]);
  expect(await add(id)).toHaveLength(1);
  expect(await items()).toMatchObject([{ product: stock }]);
});

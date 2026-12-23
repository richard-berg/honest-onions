import { randomUUID } from "node:crypto";
import { checkConventions } from "@honestonions/db";
import { startTestServer, type TestDatabase, type TestServer } from "@honestonions/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { edit, emptyReplica, receive, SCHEMA_SQL, sync, view, type Fields, type Replica } from "../src/index.ts";

const HOME = "00000000-0000-4000-8000-000000000001";
const NEIGHBOR = "00000000-0000-4000-8000-000000000002";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function freshDatabase(): Promise<TestDatabase> {
  const database = await server.freshDatabase();
  await database.migrator.query(SCHEMA_SQL);
  return database;
}

/** A device of one household: it edits its own copy and syncs when told to. */
function device(database: TestDatabase, household = HOME) {
  let replica: Replica = emptyReplica;
  return {
    put(rowId: string, fields: Fields, kind = "grocery") {
      replica = edit(replica, { type: "put", opId: randomUUID(), kind, rowId, fields });
    },
    remove(rowId: string, kind = "grocery") {
      replica = edit(replica, { type: "delete", opId: randomUUID(), kind, rowId });
    },
    async sync() {
      const sent = replica.pending;
      const changes = await sync(database.db, household, { cursor: replica.cursor, ops: sent });
      replica = receive(replica, sent, changes);
    },
    /** A sync whose answer never arrives. */
    async syncAndLoseTheAnswer() {
      await sync(database.db, household, { cursor: replica.cursor, ops: replica.pending });
    },
    list: (kind = "grocery") => view(replica, kind).map((row) => ({ id: row.rowId, ...row.fields })),
    queued: () => replica.pending.length,
  };
}

/** Two devices that both hold one unticked item, "milk". */
async function twoWithMilk(database: TestDatabase) {
  const [phone, tablet] = [device(database), device(database)];
  const milk = randomUUID();
  phone.put(milk, { text: "milk", checked: false });
  await phone.sync();
  await tablet.sync();
  return { phone, tablet, milk };
}

describe("offline edits, then reconnect", () => {
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];

  test.each(orders)("three devices lose nothing, syncing in the order %i %i %i", async (a, b, c) => {
    const database = await freshDatabase();
    const { phone, tablet, milk } = await twoWithMilk(database);
    const laptop = device(database);
    await laptop.sync();

    phone.put(milk, { checked: true });
    tablet.put(milk, { text: "whole milk" });
    const eggs = randomUUID();
    laptop.put(eggs, { text: "eggs", checked: false });

    const devices = [phone, tablet, laptop];
    for (const index of [a, b, c]) await devices[index]?.sync();
    for (const one of devices) await one.sync();

    const expected = [
      { id: milk, text: "whole milk", checked: true },
      { id: eggs, text: "eggs", checked: false },
    ].sort((x, y) => (x.id < y.id ? -1 : 1));
    for (const one of devices) {
      expect(one.list()).toEqual(expected);
      expect(one.queued()).toBe(0);
    }
  });

  test("two recipes added to one item on two devices are both kept", async () => {
    const database = await freshDatabase();
    const { phone, tablet, milk } = await twoWithMilk(database);

    phone.put(milk, { "source:a": "pancakes" });
    tablet.put(milk, { "source:b": "custard" });
    await phone.sync();
    await tablet.sync();
    await phone.sync();

    expect(phone.list()[0]).toMatchObject({ "source:a": "pancakes", "source:b": "custard" });
    expect(tablet.list()).toEqual(phone.list());
  });

  test("a resent edit is applied once, so it can't undo a later one", async () => {
    const database = await freshDatabase();
    const { phone, tablet, milk } = await twoWithMilk(database);

    phone.put(milk, { checked: true });
    await phone.syncAndLoseTheAnswer();
    await tablet.sync();
    tablet.put(milk, { checked: false });
    await tablet.sync();
    await phone.sync();

    expect(phone.queued()).toBe(0);
    expect(phone.list()[0]).toMatchObject({ checked: false });
  });

  test.each(["delete first", "edit first"])("a delete wins over a concurrent edit (%s)", async (order) => {
    const database = await freshDatabase();
    const { phone, tablet, milk } = await twoWithMilk(database);

    phone.remove(milk);
    tablet.put(milk, { checked: true });
    for (const one of order === "delete first" ? [phone, tablet] : [tablet, phone]) await one.sync();
    await phone.sync();
    await tablet.sync();

    expect(phone.list()).toEqual([]);
    expect(tablet.list()).toEqual([]);
  });
});

describe("limits of the design", () => {
  test("in one field the last to arrive wins, even if it was edited first", async () => {
    const database = await freshDatabase();
    const { phone, tablet, milk } = await twoWithMilk(database);

    phone.put(milk, { text: "edited first, synced last" });
    tablet.put(milk, { text: "edited last, synced first" });
    await tablet.sync();
    await phone.sync();
    await tablet.sync();

    expect(tablet.list()[0]).toMatchObject({ text: "edited first, synced last" });
  });

  test("one Product added on two devices offline makes two items", async () => {
    const database = await freshDatabase();
    const [phone, tablet] = [device(database), device(database)];

    phone.put(randomUUID(), { product: "butter" });
    tablet.put(randomUUID(), { product: "butter" });
    await phone.sync();
    await tablet.sync();

    expect(tablet.list()).toHaveLength(2);
  });
});

describe("households", () => {
  test("a household never receives or changes another's rows", async () => {
    const database = await freshDatabase();
    const { milk } = await twoWithMilk(database);
    const neighbor = device(database, NEIGHBOR);

    await neighbor.sync();
    expect(neighbor.list()).toEqual([]);

    neighbor.put(milk, { text: "not yours" });
    await neighbor.sync();
    const home = device(database);
    await home.sync();

    expect(home.list()).toEqual([{ id: milk, text: "milk", checked: false }]);
    expect(neighbor.list()).toEqual([{ id: milk, text: "not yours" }]);
  });

  test("the tables meet the database's conventions", async () => {
    const database = await freshDatabase();
    const client = await database.migrator.connect();
    try {
      expect(await checkConventions(client)).toEqual([]);
    } finally {
      client.release();
    }
  });
});

describe("cursors and other state", () => {
  test("a device pulling while others push misses nothing", async () => {
    const database = await freshDatabase();
    const reader = device(database);
    const writers = Array.from({ length: 8 }, (_, index) => {
      const writer = device(database);
      writer.put(randomUUID(), { text: `item ${index}` });
      return writer;
    });

    await Promise.all(writers.flatMap((writer) => [writer.sync(), reader.sync()]));
    await reader.sync();

    expect(reader.list()).toHaveLength(8);
  });

  test("a pantry syncs with no code of its own", async () => {
    const database = await freshDatabase();
    const [phone, tablet] = [device(database), device(database)];
    const flour = randomUUID();

    phone.put(flour, { product: "flour", amount: "2 kg" }, "pantry");
    await phone.sync();
    await tablet.sync();

    expect(tablet.list("pantry")).toEqual([{ id: flour, product: "flour", amount: "2 kg" }]);
    expect(tablet.list()).toEqual([]);
  });
});

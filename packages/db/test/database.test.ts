import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { checkConventions, enqueueJob, runDueJobs, tasks, withNamespace } from "../src/index.ts";
import { startTestServer, type TestDatabase, type TestServer } from "../src/testing.ts";

const ONE = "00000000-0000-4000-8000-000000000001";
const TWO = "00000000-0000-4000-8000-000000000002";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A namespaced table as a migration would make one (the schema has none yet). */
async function noteTable(database: TestDatabase): Promise<void> {
  await database.migrator.query(
    `create table note (namespace_id uuid not null, body text not null);
     alter table note enable row level security;
     alter table note force row level security;
     create policy tenant_isolation on note
       using (namespace_id = hon_namespace_id()) with check (namespace_id = hon_namespace_id())`,
  );
}

describe("conventions", () => {
  test("the migrated database conforms", async () => {
    const database = await server.freshDatabase();
    const client = await database.migrator.connect();
    try {
      expect(await checkConventions(client)).toEqual([]);
      await noteTable(database);
      expect(await checkConventions(client)).toEqual([]);
    } finally {
      client.release();
    }
  });

  test("each broken convention is reported", async () => {
    const database = await server.freshDatabase();
    const client = await database.migrator.connect();
    try {
      await client.query(
        `create table bare (namespace_id uuid not null, at timestamp);
         create policy open on bare using (true);
         grant truncate on bare to hon_app`,
      );
      expect(await checkConventions(client)).toEqual([
        "bare: row-level security is not enabled",
        "bare: row-level security is not forced (ALTER TABLE … FORCE ROW LEVEL SECURITY)",
        "bare: policy tenant_isolation is missing",
        "bare: permissive policy open widens tenant_isolation; make it restrictive",
        "bare.at: use timestamptz, not timestamp",
        "bare: hon_app has TRUNCATE",
      ]);
    } finally {
      client.release();
    }
  });
});

describe("withNamespace", () => {
  const count = sql`select count(*)::int as n from note`;

  test("a namespace sees and writes only its own rows", async () => {
    const database = await server.freshDatabase();
    await noteTable(database);
    await withNamespace(database.db, ONE, (tx) => tx.execute(sql`insert into note values (${ONE}, 'mine')`));

    expect((await withNamespace(database.db, ONE, (tx) => tx.execute(count))).rows).toEqual([{ n: 1 }]);
    expect((await withNamespace(database.db, TWO, (tx) => tx.execute(count))).rows).toEqual([{ n: 0 }]);
    expect((await database.db.execute(count)).rows).toEqual([{ n: 0 }]);
    await expect(
      withNamespace(database.db, TWO, (tx) => tx.execute(sql`insert into note values (${ONE}, 'theirs')`)),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});

describe("jobs", () => {
  const queued = "select count(*)::int as n from graphile_worker._private_jobs";

  test("the app enqueues a job and the worker runs it", async () => {
    const database = await server.freshDatabase();
    await enqueueJob(database.db, "system.noop", { note: "hello" });
    expect((await database.migrator.query(queued)).rows).toEqual([{ n: 1 }]);

    const seen: unknown[] = [];
    await runDueJobs(database.migratorUrl, {
      ...tasks,
      "system.noop": (payload) => {
        seen.push(payload);
      },
    });
    expect(seen).toEqual([{ note: "hello" }]);
    expect((await database.migrator.query(queued)).rows).toEqual([{ n: 0 }]);
  });

  test("a rolled-back transaction enqueues nothing", async () => {
    const database = await server.freshDatabase();
    await expect(
      database.db.transaction(async (tx) => {
        await enqueueJob(tx, "system.noop");
        throw new Error("undo");
      }),
    ).rejects.toThrow("undo");
    expect((await database.migrator.query(queued)).rows).toEqual([{ n: 0 }]);
  });

  test("a malformed task name is refused", async () => {
    const database = await server.freshDatabase();
    await expect(enqueueJob(database.db, "nodots")).rejects.toThrow();
  });
});

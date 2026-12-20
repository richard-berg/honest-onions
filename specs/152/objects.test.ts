// Target: apps/api/test/objects.test.ts
import { withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { DRAFT_FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A recipe's Version, distinct by `message`. */
const version = (message: string, extra: Record<string, unknown> = {}) =>
  Version.parse({
    format: DRAFT_FORMAT,
    implementation: { id: "t", params: {}, produces: [{ port: "out", product: "p" }], nodes: [], outputs: {} },
    parents: [],
    lock: {},
    meta: { message },
    ...extra,
  });

/** A fresh database with two households. */
async function setup() {
  const database = await server.freshDatabase();
  const mine = await createHousehold(database.db, "Mine");
  const theirs = await createHousehold(database.db, "Theirs");
  const put = async (message: string, namespace = mine) => {
    const body = version(message);
    const id = versionId(body);
    expect(await putVersion(database.db, namespace, id, body)).toEqual({ ok: true, id });
    return id;
  };
  return { db: database.db, mine, theirs, put };
}

describe("objects", () => {
  test("a Version put under its content id is read back", async () => {
    const { db, mine, put } = await setup();
    const id = await put("first");
    expect(await getVersion(db, mine, id)).toEqual(version("first"));
  });

  test("putting the same Version twice is not an error", async () => {
    const { put } = await setup();
    expect(await put("first")).toBe(await put("first"));
  });

  test("the stored body is the canonical form", async () => {
    const { db, mine } = await setup();
    const body = version("tags");
    body.implementation.tags = ["b", "a"];
    const id = versionId(body);
    expect(await putVersion(db, mine, id, body)).toEqual({ ok: true, id });
    expect((await getVersion(db, mine, id))?.implementation.tags).toEqual(["a", "b"]);
  });

  test("a claimed id that is not the body's content id is refused, and nothing is stored", async () => {
    const { db, mine } = await setup();
    const claimed = `sha-256:${"a".repeat(64)}`;
    const computed = versionId(version("first"));
    expect(await putVersion(db, mine, claimed, version("first"))).toEqual({
      ok: false,
      reason: "mismatch",
      id: computed,
    });
    expect(await getVersion(db, mine, claimed)).toBeUndefined();
    expect(await getVersion(db, mine, computed)).toBeUndefined();
  });

  test("a body that is not a Version is rejected", async () => {
    const { db, mine } = await setup();
    await expect(putVersion(db, mine, `sha-256:${"a".repeat(64)}`, { format: "nope" })).rejects.toThrow();
  });

  test("the app can neither change nor delete a stored object", async () => {
    const { db, mine, put } = await setup();
    await put("first");
    for (const statement of [sql`update objects set kind = kind`, sql`delete from objects`])
      await expect(withNamespace(db, mine, (tx) => tx.execute(statement))).rejects.toMatchObject({
        cause: { code: "42501" },
      });
  });

  test("another namespace can't read an object, and no namespace sees any", async () => {
    const { db, theirs, put } = await setup();
    const id = await put("first");
    expect(await getVersion(db, theirs, id)).toBeUndefined();
    expect((await db.execute(sql`select count(*)::int as n from objects`)).rows).toEqual([{ n: 0 }]);
    const unfiltered = await withNamespace(db, theirs, (tx) => tx.execute(sql`select count(*)::int as n from objects`));
    expect(unfiltered.rows).toEqual([{ n: 0 }]);
  });

  test("two namespaces can each hold the same Version", async () => {
    const { db, theirs, put } = await setup();
    const id = await put("first");
    await put("first", theirs);
    expect(await getVersion(db, theirs, id)).toEqual(version("first"));
  });
});

describe("refs", () => {
  test("a ref is created when none is expected, then moves from the expected target", async () => {
    const { db, mine, put } = await setup();
    const one = await put("one");
    const two = await put("two");
    expect(await getRef(db, mine, "soup")).toBeUndefined();
    expect(await moveRef(db, mine, { name: "soup", expected: null, target: one })).toEqual({ ok: true, seq: 1 });
    expect(await moveRef(db, mine, { name: "soup", expected: one, target: two })).toEqual({ ok: true, seq: 2 });
    expect(await getRef(db, mine, "soup")).toEqual({ name: "soup", target: two, seq: 2 });
  });

  test("a stale expected target is a conflict that names the current one", async () => {
    const { db, mine, put } = await setup();
    const one = await put("one");
    const two = await put("two");
    await moveRef(db, mine, { name: "soup", expected: null, target: one });
    expect(await moveRef(db, mine, { name: "soup", expected: two, target: two })).toEqual({
      ok: false,
      reason: "conflict",
      current: one,
    });
    expect(await moveRef(db, mine, { name: "soup", expected: null, target: two })).toEqual({
      ok: false,
      reason: "conflict",
      current: one,
    });
    expect(await getRef(db, mine, "soup")).toEqual({ name: "soup", target: one, seq: 1 });
  });

  test("moving a ref that doesn't exist from a target is a conflict", async () => {
    const { db, mine, put } = await setup();
    const one = await put("one");
    expect(await moveRef(db, mine, { name: "soup", expected: one, target: one })).toEqual({
      ok: false,
      reason: "conflict",
      current: null,
    });
    expect(await getRef(db, mine, "soup")).toBeUndefined();
  });

  test("of two moves from the same target, exactly one wins", async () => {
    const { db, mine, put } = await setup();
    const one = await put("one");
    const two = await put("two");
    const three = await put("three");
    await moveRef(db, mine, { name: "soup", expected: null, target: one });
    const results = await Promise.all(
      [two, three].map((target) => moveRef(db, mine, { name: "soup", expected: one, target })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ reason: "conflict" });
    expect((await getRef(db, mine, "soup"))?.seq).toBe(2);
  });

  test("a ref can't point at an object the namespace doesn't have", async () => {
    const { db, mine, theirs, put } = await setup();
    const other = await put("theirs only", theirs);
    expect(await moveRef(db, mine, { name: "soup", expected: null, target: other })).toEqual({
      ok: false,
      reason: "missing-object",
    });
    expect(await getRef(db, mine, "soup")).toBeUndefined();
  });

  test("refs are private to their namespace", async () => {
    const { db, mine, theirs, put } = await setup();
    const one = await put("one");
    await put("one", theirs);
    await moveRef(db, mine, { name: "soup", expected: null, target: one });
    expect(await getRef(db, theirs, "soup")).toBeUndefined();
    expect(await moveRef(db, theirs, { name: "soup", expected: null, target: one })).toEqual({ ok: true, seq: 1 });
  });

  test("a ref name that isn't lowercase ids joined by / is rejected", async () => {
    const { db, mine, put } = await setup();
    const one = await put("one");
    await expect(moveRef(db, mine, { name: "Soup", expected: null, target: one })).rejects.toThrow();
  });
});

import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { localReferenceId, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { commitVersions } from "../src/commit.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion } from "../src/objects.ts";

// A commit stores its Versions, ref moves, and Products, or none of them.

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const recipe = (message: string, parents: string[] = []) => {
  const body = Version.parse({
    format: FORMAT,
    implementation: {
      id: "soup",
      params: {},
      produces: [{ port: "out", product: localReferenceId("p", "soup") }],
      nodes: [{ id: "water", kind: "input", product: localReferenceId("p", "water"), qty: "1 g" }],
      outputs: { out: { from: "water" } },
    },
    parents,
    lock: {},
    meta: { message },
  });
  return { id: versionId(body), body };
};
const one = recipe("one");
const two = recipe("two");
const product = { id: localReferenceId("p", "soup"), slug: "soup", name: "Soup" };

async function setup() {
  const database = await server.freshDatabase();
  const household = await createHousehold(database.db, "mine");
  const stored = async () => ({
    one: await getVersion(database.db, household, one.id),
    soup: await getRef(database.db, household, "soup"),
    stew: await getRef(database.db, household, "stew"),
    products: await withNamespace(database.db, household, (tx) => tx.select().from(schema.products)),
  });
  const nothing = { one: undefined, soup: undefined, stew: undefined, products: [] };
  return { db: database.db, household, stored, nothing };
}

const both = {
  versions: [one, two],
  moves: [
    { name: "soup", expected: null, target: one.id },
    { name: "stew", expected: null, target: two.id },
  ],
  products: [product],
};

describe("commitVersions", () => {
  test("stores the Versions, refs, and Products together", async () => {
    const { db, household, stored } = await setup();
    await expect(commitVersions(db, household, both)).resolves.toEqual({
      ok: true,
      ids: [one.id, two.id],
      seqs: [1, 1],
    });
    const after = await stored();
    expect(after.one).toEqual(one.body);
    expect(after.stew?.target).toBe(two.id);
    expect(after.products).toHaveLength(1);
  });

  test("a conflict on the second ref stores nothing", async () => {
    const { db, household, stored, nothing } = await setup();
    const moves = [
      { name: "soup", expected: null, target: one.id },
      { name: "stew", expected: one.id, target: two.id },
    ];
    await expect(commitVersions(db, household, { ...both, moves })).resolves.toEqual({
      ok: false,
      reason: "conflict",
      name: "stew",
      current: null,
    });
    expect(await stored()).toEqual(nothing);
  });

  test("a failure partway stores nothing", async () => {
    const { db, household, stored, nothing } = await setup();
    const failing = commitVersions(db, household, both, () => Promise.reject(new Error("disk full")));
    await expect(failing).rejects.toThrow("disk full");
    expect(await stored()).toEqual(nothing);
  });

  test("one refused Version keeps the sound one out too", async () => {
    const { db, household, stored, nothing } = await setup();
    const orphan = recipe("orphan", [`sha-256:${"a".repeat(64)}`]);
    await expect(commitVersions(db, household, { ...both, versions: [one, two, orphan] })).resolves.toMatchObject({
      ok: false,
      reason: "invalid",
      refusals: [{ index: 2, path: ["body", "parents", "0"], missing: true }],
    });
    expect(await stored()).toEqual(nothing);
  });
});

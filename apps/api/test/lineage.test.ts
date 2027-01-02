// Target: apps/api/test/lineage.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { localReferenceId, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";

// #354: the extract and inline routes record lineage on the Versions they save.

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const recipe = (id: string, nodes: unknown[], from: string, lock: Record<string, string> = {}): Version =>
  Version.parse({
    format: FORMAT,
    implementation: {
      id,
      name: id,
      produces: [{ port: "out", product: localReferenceId("p", id) }],
      params: { batch: { kind: "scale", default: "1 {recipe}" } },
      nodes,
      outputs: { out: { from } },
    },
    parents: [],
    lock,
  });
const input = (id: string, product: string = id) => ({
  id,
  kind: "input",
  product: localReferenceId("p", product),
  qty: "100 g",
});
const op = (id: string, ...inputs: string[]) => ({
  id,
  kind: "op",
  technique: localReferenceId("t", "mix"),
  in: inputs,
  text: "Mix.",
});
const use = (id: string, implementation: string) => ({
  id,
  kind: "use",
  product: localReferenceId("p", implementation),
  qty: "1 {recipe}",
  measured: "after",
  select: { implementation },
});

const dough = recipe("dough", [input("flour"), input("water"), op("knead", "flour", "water")], "knead");
const doughId = versionId(dough);
const bread = recipe(
  "bread",
  [use("dough", "dough"), input("salt"), op("shape", "dough", "salt"), op("bake", "shape")],
  "bake",
  { dough: doughId },
);
const breadId = versionId(bread);

/** A fresh database where a household holds the bread, its dough, and their Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const owner = async (name: string) => {
    const id = await createHousehold(database.db, name);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const invite = await createInvite(database.db, { expiresAt, householdId: id, role: "owner" });
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: "correct horse battery", invite }),
    });
    expect(res.status).toBe(200);
    const session = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { id, session };
  };
  const mine = await owner("mine");
  await withNamespace(database.db, mine.id, async (tx) => {
    for (const id of ["flour", "water", "salt", "dough", "bread"])
      await tx.insert(schema.products).values({
        namespaceId: mine.id,
        id: localReferenceId("p", id),
        body: { id: localReferenceId("p", id), slug: id, name: id },
      });
  });
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    await putVersion(database.db, mine.id, id, version);
    expect(await moveRef(database.db, mine.id, { name: ref, expected: null, target: id })).toMatchObject({ ok: true });
  };
  await store("dough", dough);
  await store("bread", bread);

  const post = (action: "extract" | "inline", body: unknown) =>
    app.request(`/api/v1/recipes/bread/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: mine.session, Origin: ORIGIN },
      body: JSON.stringify(body),
    });
  /** The Version the ref's head names. */
  const headOf = async (ref: string) => {
    const held = await getRef(database.db, mine.id, ref);
    if (held === undefined) throw new Error(`no ref ${ref}`);
    const version = await getVersion(database.db, mine.id, held.target);
    if (version === undefined) throw new Error(`no Version at ${ref}`);
    return { id: held.target, version };
  };
  return { post, headOf };
}

const extractShape = { expected: breadId, nodes: ["shape"], product: "Shaped Loaf" };

describe("lineage on Versions made by extract and inline", () => {
  test("extract records what moved into the new recipe on the parent's new Version", async () => {
    const { post, headOf } = await setup();
    expect((await post("extract", extractShape)).status).toBe(201);
    const parent = (await headOf("bread")).version;
    expect(parent.format).toBe("recipe-graph/2.0");
    expect(parent.lineage).toEqual([
      { kind: "extract", from: ["dough", "salt", "shape"], to: ["shape"], child: "shaped-loaf" },
    ]);
  });

  test("the extracted recipe's first Version has no lineage and keeps the head's format", async () => {
    const { post, headOf } = await setup();
    expect((await post("extract", extractShape)).status).toBe(201);
    const child = (await headOf("shaped-loaf")).version;
    expect(child.lineage).toBeUndefined();
    expect(child.format).toBe(FORMAT);
  });

  test("inline records only its own change on the new Version, not the head's earlier lineage", async () => {
    const { post, headOf } = await setup();
    expect((await post("extract", extractShape)).status).toBe(201);
    const extracted = (await headOf("bread")).id;
    expect((await post("inline", { expected: extracted, node: "shape" })).status).toBe(201);
    const parent = (await headOf("bread")).version;
    expect(parent.format).toBe("recipe-graph/2.0");
    expect(parent.lineage).toEqual([
      { kind: "inline", from: ["shape"], to: ["dough", "salt", "shape"], child: "shaped-loaf" },
    ]);
  });
});

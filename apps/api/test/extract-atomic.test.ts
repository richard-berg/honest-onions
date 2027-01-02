// Target: apps/api/test/extract-atomic.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { privateProductId, localReferenceId, FORMAT, Product, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";

// An extract stores both Versions, both refs, and the Product, or none of them.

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

/** A fresh database where the first of two households holds the bread, its dough, and their Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const logged: string[] = [];
  const app = createApp({ logger: { error: (_fields, message) => logged.push(message) }, auth, db: database.db });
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
  const theirs = await owner("theirs");
  await withNamespace(database.db, mine.id, async (tx) => {
    for (const id of ["flour", "water", "salt", "dough", "bread", "mid", "outer"])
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

  const post = (action: "extract" | "inline", body: unknown, session = mine.session, ref = "bread") =>
    app.request(`/api/v1/recipes/${ref}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: session, Origin: ORIGIN },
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
  const view = async (ref: string) => {
    const res = await app.request(`/api/v1/recipes/${ref}/view`, { headers: { Cookie: mine.session } });
    expect(res.status).toBe(200);
    return (await res.json()) as { issues: string[]; shopping: { product: string; totals: string[] }[] };
  };
  const products = async () => {
    const rows = await withNamespace(database.db, mine.id, (tx) =>
      tx.select({ body: schema.products.body }).from(schema.products),
    );
    return rows.map((row) => Product.parse(row.body));
  };
  return { app, database, mine, theirs, store, post, headOf, view, products, logged };
}

const extract = { expected: breadId, nodes: ["shape"], product: "Shaped Loaf" };
const rollShape = () => recipe("roll", [input("flour"), op("shape", "flour"), op("bake", "shape")], "bake");

describe("extracting is all or nothing", () => {
  test("moves no ref for the extract that loses a race for one new Product name", async () => {
    const { post, store, headOf, mine, database, products } = await setup();
    const roll = rollShape();
    await store("roll", roll);
    const [a, b] = await Promise.all([
      post("extract", extract),
      post("extract", { ...extract, expected: versionId(roll) }, mine.session, "roll"),
    ]);
    const outcomes = [
      { ref: "bread", before: breadId, status: a.status },
      { ref: "roll", before: versionId(roll), status: b.status },
    ];
    expect(outcomes.map((o) => o.status)).toContain(201);
    for (const { ref, before, status } of outcomes) {
      expect([201, 409]).toContain(status);
      const head = await headOf(ref);
      if (status === 201) expect(head.version.parents).toEqual([before]);
      else expect(head.id).toBe(before);
    }
    expect((await products()).filter((p) => p.id === privateProductId("shaped-loaf"))).toHaveLength(1);
    expect(await getRef(database.db, mine.id, "shaped-loaf")).toBeDefined();
  });

  test("moves no ref when storing the Product fails, and logs the failure", async () => {
    const { post, headOf, mine, database, logged } = await setup();
    await database.migrator.query(
      `create function refuse_product() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`,
    );
    await database.migrator.query(
      `create trigger refuse_product before insert on products for each row execute function refuse_product()`,
    );
    const res = await post("extract", extract);
    expect(res.status).toBe(500);
    expect(logged).toEqual(["unhandled error"]);
    expect((await headOf("bread")).id).toBe(breadId);
    expect(await getRef(database.db, mine.id, "shaped-loaf")).toBeUndefined();
  });
});

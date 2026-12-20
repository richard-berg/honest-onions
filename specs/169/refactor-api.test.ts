// Target: apps/api/test/refactor.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { DRAFT_FORMAT, Product, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";
import { openApiDocument } from "../src/openapi.ts";

// #169: extract steps into a new recipe the parent uses, and inline a use back, from the household's library.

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
    format: DRAFT_FORMAT,
    implementation: {
      id,
      name: id,
      produces: [{ port: "out", product: id }],
      params: { batch: { kind: "scale", default: "1 {recipe}" } },
      nodes,
      outputs: { out: { from } },
    },
    parents: [],
    lock,
  });
const input = (id: string, product: string = id) => ({ id, kind: "input", product, qty: "100 g" });
const op = (id: string, ...inputs: string[]) => ({ id, kind: "op", technique: "mix", in: inputs, text: "Mix." });
const use = (id: string, implementation: string) => ({
  id,
  kind: "use",
  product: implementation,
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
  const theirs = await owner("theirs");
  await withNamespace(database.db, mine.id, async (tx) => {
    for (const id of ["flour", "water", "salt", "dough", "bread", "mid", "outer"])
      await tx.insert(schema.products).values({ namespaceId: mine.id, id, body: { id, name: id } });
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
  return { app, database, mine, theirs, store, post, headOf, view, products };
}

const nodeIds = (version: Version) => version.implementation.nodes.map((n) => n.id).sort();
const extractShape = { expected: breadId, nodes: ["shape"], product: "Shaped Loaf" };

describe("extracting a sub-recipe", () => {
  test("saves a new recipe for the steps and a new Version of the parent that uses it", async () => {
    const { post, headOf, view } = await setup();
    const before = await view("bread");
    const res = await post("extract", extractShape);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ref: "shaped-loaf", seq: 2 });

    const child = (await headOf("shaped-loaf")).version;
    expect(child.implementation).toMatchObject({ id: "shaped-loaf", name: "Shaped Loaf" });
    expect(nodeIds(child)).toEqual(["dough", "salt", "shape"]);
    expect(child.parents).toEqual([]);
    expect(child.lock).toEqual({ dough: doughId });

    const parent = (await headOf("bread")).version;
    expect(nodeIds(parent)).toEqual(["bake", "shape"]);
    expect(parent.parents).toEqual([breadId]);
    expect(parent.lock).toEqual({ shape: (await headOf("shaped-loaf")).id });

    const after = await view("bread");
    expect(after.issues).toEqual([]);
    expect(after.shopping).toEqual(before.shopping);
  });

  test("adds the named Product to the household", async () => {
    const { post, products } = await setup();
    expect((await post("extract", extractShape)).status).toBe(201);
    expect(await products()).toContainEqual({ id: "shaped-loaf", name: "Shaped Loaf" });
  });

  test("uses a Product the household already has by name, whatever its case", async () => {
    const { post, headOf, products, database, mine } = await setup();
    await withNamespace(database.db, mine.id, (tx) =>
      tx
        .insert(schema.products)
        .values({ namespaceId: mine.id, id: "loaf-shaped", body: { id: "loaf-shaped", name: "shaped loaf" } }),
    );
    const res = await post("extract", extractShape);
    expect(res.status).toBe(201);
    expect((await headOf("loaf-shaped")).version.implementation.produces).toEqual([
      { port: "out", product: "loaf-shaped" },
    ]);
    expect((await products()).map((p) => p.id)).not.toContain("shaped-loaf");
  });

  test("numbers the new recipe when its name is taken", async () => {
    const { post, store, headOf } = await setup();
    await store("shaped-loaf", recipe("shaped-loaf", [input("salt")], "salt"));
    const res = await post("extract", extractShape);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ref: "shaped-loaf-2" });
    expect((await headOf("shaped-loaf-2")).version.implementation.id).toBe("shaped-loaf-2");
    expect((await headOf("shaped-loaf")).version.implementation.nodes).toHaveLength(1);
  });

  test.each([
    ["a node that isn't there", { nodes: ["nope"] }, "/body/nodes"],
    ["steps with two results", { nodes: ["dough", "salt"] }, "/body/nodes"],
    ["a name with no letters or digits", { product: "!!!" }, "/body/product"],
  ])("refuses %s, saving nothing", async (_, change, pointer) => {
    const { post, headOf, database, mine } = await setup();
    const res = await post("extract", { ...extractShape, ...change });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ errors: [{ pointer }] });
    expect((await headOf("bread")).id).toBe(breadId);
    expect(await getRef(database.db, mine.id, "shaped-loaf")).toBeUndefined();
  });

  test("refuses a stale head, saving nothing", async () => {
    const { post, headOf, database, mine } = await setup();
    const res = await post("extract", { ...extractShape, expected: doughId });
    expect(res.status).toBe(409);
    expect((await headOf("bread")).id).toBe(breadId);
    expect(await getRef(database.db, mine.id, "shaped-loaf")).toBeUndefined();
  });
});

describe("inlining a sub-recipe", () => {
  test("saves a new Version with the sub-recipe's nodes and its Lock entries", async () => {
    const { post, headOf, view } = await setup();
    const before = await view("bread");
    expect((await post("extract", extractShape)).status).toBe(201);
    const extracted = (await headOf("bread")).id;

    const res = await post("inline", { expected: extracted, node: "shape" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ seq: 3 });
    const parent = (await headOf("bread")).version;
    expect(nodeIds(parent)).toEqual(["bake", "dough", "salt", "shape"]);
    expect(parent.parents).toEqual([extracted]);
    expect(parent.lock).toEqual({ dough: doughId });
    const after = await view("bread");
    expect(after.issues).toEqual([]);
    expect(after.shopping).toEqual(before.shopping);
  });

  test("moves a Lock entry with a node renamed because the parent has that name", async () => {
    const { post, store, headOf, view } = await setup();
    const mid = recipe("mid", [use("dough", "dough"), op("rest", "dough")], "rest", { dough: doughId });
    const outer = recipe("outer", [input("dough", "salt"), use("sub", "mid"), op("join", "dough", "sub")], "join", {
      sub: versionId(mid),
    });
    await store("mid", mid);
    await store("outer", outer);
    const res = await post("inline", { expected: versionId(outer), node: "sub" }, undefined, "outer");
    expect(res.status).toBe(201);
    expect((await headOf("outer")).version.lock).toEqual({ sub_dough: doughId });
    expect((await view("outer")).issues).toEqual([]);
  });

  test.each([["salt"], ["nope"]])("refuses the node %s, saving nothing", async (node) => {
    const { post, headOf } = await setup();
    const res = await post("inline", { expected: breadId, node });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ errors: [{ pointer: "/body/node" }] });
    expect((await headOf("bread")).id).toBe(breadId);
  });

  test("refuses a stale head", async () => {
    const { post, headOf } = await setup();
    expect((await post("inline", { expected: doughId, node: "dough" })).status).toBe(409);
    expect((await headOf("bread")).id).toBe(breadId);
  });
});

test("another household can't extract or inline", async () => {
  const { post, theirs, headOf } = await setup();
  expect((await post("extract", extractShape, theirs.session)).status).toBe(404);
  expect((await post("inline", { expected: breadId, node: "dough" }, theirs.session)).status).toBe(404);
  expect((await headOf("bread")).id).toBe(breadId);
});

test("both actions are in the OpenAPI document", async () => {
  const { app } = await setup();
  expect(openApiDocument(app).paths).toMatchObject({
    "/api/v1/recipes/{ref}/extract": { post: { operationId: "extractSubRecipe" } },
    "/api/v1/recipes/{ref}/inline": { post: { operationId: "inlineSubRecipe" } },
  });
});

// Target: apps/api/test/inline-route.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { localReferenceId, FORMAT, Product, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";

// The inline route saves only a recipe the cook can open, with its Lock following renamed nodes.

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
  return { app, database, mine, theirs, store, post, headOf, view, products };
}

/** A recipe scaled by weight whose one input takes the param's value. */
const kid = (nodes: unknown[], from: string, lock: Record<string, string> = {}) =>
  Version.parse({
    ...recipe("mid", nodes, from, lock),
    implementation: {
      ...recipe("mid", nodes, from).implementation,
      params: { w: { kind: "scale", default: "500 g" } },
    },
  });
const uses = (id: string, implementation: string, qty: string) => ({ ...use(id, implementation), qty });

describe("inlining through the API", () => {
  test("turns the sub-recipe's param refs into amounts, so the recipe still opens", async () => {
    const { post, store, headOf, view, mine } = await setup();
    const child = kid([{ ...input("flour"), qty: "$w" }, op("mix", "flour")], "mix");
    await store("mid", child);
    const outer = recipe("outer", [uses("part", "mid", "500 g"), op("finish", "part")], "finish", {
      part: versionId(child),
    });
    await store("outer", outer);
    const res = await post("inline", { expected: versionId(outer), node: "part" }, mine.session, "outer");
    expect(res.status).toBe(201);
    const head = await headOf("outer");
    expect(head.version.implementation.nodes.find((n) => n.id === "flour")).toMatchObject({ qty: "500 g" });
    expect((await view("outer")).issues).toEqual([]);
  });

  test("keys the moved Lock entries by the ids the nodes were renamed to", async () => {
    const { post, store, headOf, view, mine } = await setup();
    const child = recipe("mid", [use("dough", "dough"), op("mix", "dough")], "mix", { dough: doughId });
    await store("mid", child);
    const outer = recipe(
      "outer",
      [
        use("part", "mid"),
        input("dough", "salt"),
        input("part_dough", "water"),
        op("finish", "part", "dough", "part_dough"),
      ],
      "finish",
      { part: versionId(child) },
    );
    await store("outer", outer);
    const res = await post("inline", { expected: versionId(outer), node: "part" }, mine.session, "outer");
    expect(res.status).toBe(201);
    const { version } = await headOf("outer");
    const ids = version.implementation.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    const moved = version.implementation.nodes.filter((n) => n.kind === "use");
    expect(moved).toHaveLength(1);
    expect(version.lock).toEqual({ [moved[0]?.id ?? ""]: doughId });
    expect((await view("outer")).issues).toEqual([]);
  });
});

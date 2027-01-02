// Target: apps/api/test/canonical-refusal.test.ts
// An unstorable body is a 422 that stores nothing, never a 500.
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { localReferenceId, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { listRefs, moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";
const PROBLEMS = "https://honestonions.org/problems/";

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

/** A household holding the bread and its dough. */
async function setup() {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const home = await createHousehold(db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(db, { expiresAt, householdId: home, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  const session = signUp.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  await withNamespace(db, home, async (tx) => {
    for (const id of ["flour", "water", "salt", "dough", "bread"])
      await tx.insert(schema.products).values({
        namespaceId: home,
        id: localReferenceId("p", id),
        body: { id: localReferenceId("p", id), slug: id, name: id },
      });
  });
  for (const [ref, version] of [
    ["dough", dough],
    ["bread", bread],
  ] as const) {
    const id = versionId(version);
    await putVersion(db, home, id, version);
    await moveRef(db, home, { name: ref, expected: null, target: id });
  }

  const post = (path: "versions" | "check" | "extract", body: unknown) =>
    app.request(`/api/v1/recipes/bread/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: session, Origin: ORIGIN },
      body: JSON.stringify(body),
    });
  const refs = async () => (await listRefs(db, home)).map(({ ref }) => [ref.name, ref.target]);
  const productIds = async () => {
    const rows = await withNamespace(db, home, (tx) => tx.select({ id: schema.products.id }).from(schema.products));
    return rows.map((row) => row.id).sort();
  };
  return { post, refs, productIds };
}

/** The bread's next Version, with these fields on its recipe. */
const edited = (over: Record<string, unknown>) => ({
  ...bread,
  parents: [breadId],
  implementation: { ...bread.implementation, ...over },
});

/** The first two lack canonical form. The others have one, but cannot go in jsonb. */
const refused = [
  ["a string that isn't NFC", { name: "Cre\u0300me" }],
  ["a repeated set element", { tags: ["a", "a"] }],
  ["a NUL in a string", { name: "Loaf\u0000bread" }],
  ["a NUL in a key", { params: { ["pots\u0000"]: { kind: "scale", default: "1 {pot}" } } }],
] as const;

async function invalid(res: Response, pointer: string) {
  expect(res.status).toBe(422);
  expect(await res.json()).toMatchObject({
    type: `${PROBLEMS}validation-failed`,
    errors: [{ pointer, code: "custom" }],
  });
}

describe("an unstorable body", () => {
  test.each(refused)("can't be saved as a Version: %s", async (_, over) => {
    const { post, refs } = await setup();
    const before = await refs();
    await invalid(await post("versions", edited(over)), "/body");
    expect(await refs()).toEqual(before);
  });

  test.each(refused)("can't be checked as a draft: %s", async (_, over) => {
    const { post } = await setup();
    await invalid(await post("check", edited(over)), "/body");
  });

  test.each(["Cre\u0300me Loaf", "Loaf\u0000bread"])("can't name an extracted recipe %j", async (product) => {
    const { post, refs, productIds } = await setup();
    const before = { refs: await refs(), products: await productIds() };
    const body = { expected: breadId, nodes: ["shape"], product };
    await invalid(await post("extract", body), "/body/product");
    expect({ refs: await refs(), products: await productIds() }).toEqual(before);
  });

  test("a storable body saves under the same content id as before", async () => {
    const { post } = await setup();
    const next = Version.parse(edited({ name: "Cr\u00e8me", tags: ["b", "a"] }));
    const res = await post("versions", next);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ id: versionId(next) });
  });
});

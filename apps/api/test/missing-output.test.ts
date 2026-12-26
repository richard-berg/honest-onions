import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const stock = (outputs: Version["implementation"]["outputs"], primary = "broth") =>
  Version.parse({
    format: FORMAT,
    implementation: {
      id: "stock",
      params: { amount: { kind: "scale", default: "100 g" } },
      produces: [
        { port: primary, product: "stock" },
        { port: "solids", product: "vegetables" },
      ],
      nodes: [
        { id: "water", kind: "input", product: "water", qty: "100 g" },
        { id: "carrot", kind: "input", product: "carrot", qty: "10 g" },
      ],
      outputs,
    },
    parents: [],
    lock: {},
  });

const complete = stock({ broth: { from: "water" }, solids: { from: "carrot" } });
const missing = stock({ broth: { from: "water" } });
const parent = Version.parse({
  format: FORMAT,
  implementation: {
    id: "soup",
    params: {},
    produces: [{ port: "out", product: "soup" }],
    nodes: [
      {
        id: "veg",
        kind: "use",
        product: "vegetables",
        qty: "10 g",
        measured: "after",
        select: { implementation: "stock" },
      },
    ],
    outputs: { out: { from: "veg" } },
  },
  parents: [],
  lock: { veg: versionId(missing) },
});

async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const household = await createHousehold(database.db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(database.db, { expiresAt, householdId: household, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  expect(signUp.status).toBe(200);
  const cookie = signUp.headers
    .getSetCookie()
    .map((part) => part.split(";")[0])
    .join("; ");
  const post = (path: string, body: unknown) =>
    app.request(`/api/v1${path}`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const view = (ref: string) => app.request(`/api/v1/recipes/${ref}/view`, { headers: { Cookie: cookie } });
  /** Stores a Version the way an older server did, without the save route's checks. */
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    expect(await putVersion(database.db, household, id, version)).toEqual({ ok: true, id });
    expect(await moveRef(database.db, household, { name: ref, expected: null, target: id })).toMatchObject({
      ok: true,
    });
  };
  return { database, household, post, view, store };
}

describe("a produced port without an output", () => {
  test("save refuses each missing output and stores neither the Version nor its ref", async () => {
    const { database, household, post } = await setup();
    const version = stock({}, "broth/~");
    const res = await post("/recipes/stock/versions", version);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      type: "https://honestonions.org/problems/validation-failed",
      errors: [
        { pointer: "/body/implementation/outputs/broth~1~0", code: "custom" },
        { pointer: "/body/implementation/outputs/solids", code: "custom" },
      ],
    });
    expect(await getVersion(database.db, household, versionId(version))).toBeUndefined();
    expect(await getRef(database.db, household, "stock")).toBeUndefined();
  });

  test("sync refuses a missing byproduct and stores no part of the batch", async () => {
    const { database, household, post } = await setup();
    const objects = [complete, missing].map((body) => ({ id: versionId(body), body }));
    const res = await post("/sync/push", {
      objects,
      refs: [{ name: "stock", expected: null, target: versionId(complete) }],
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      errors: [{ pointer: "/body/objects/1/body/implementation/outputs/solids", code: "custom" }],
    });
    for (const { id } of objects) expect(await getVersion(database.db, household, id)).toBeUndefined();
    expect(await getRef(database.db, household, "stock")).toBeUndefined();
  });

  test.each(["stock", "soup"])("view reports the missing output when %s is the root", async (ref) => {
    const { store, view } = await setup();
    await store("stock", missing);
    if (ref === "soup") await store("soup", parent);
    const res = await view(ref);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      issues: ["stock: produces port solids has no output"],
      expanded: null,
      graph: null,
    });
  });

  test("a recipe with both outputs saves and expands", async () => {
    const { post, view } = await setup();
    expect((await post("/recipes/stock/versions", complete)).status).toBe(201);
    const res = await view("stock");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      issues: [],
      expanded: expect.stringContaining("solids: vegetables"),
      graph: { nodes: [{ path: "water" }, { path: "carrot" }] },
    });
  });
});

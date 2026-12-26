// Target: apps/api/test/library.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { openApiDocument } from "../src/openapi.ts";

const ORIGIN = "http://localhost";
const PROBLEMS = "https://honestonions.org/problems/";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A recipe's Version, distinct by `message`. */
const version = (message: string, parents: string[] = [], implementation: Record<string, unknown> = {}) =>
  Version.parse({
    format: FORMAT,
    implementation: {
      id: "toast",
      params: {},
      produces: [{ port: "out", product: "p" }],
      nodes: [{ id: "water", kind: "input", product: "water", qty: "1 g" }],
      outputs: { out: { from: "water" } },
      ...implementation,
    },
    parents,
    lock: {},
    meta: { message },
  });

/** A fresh database with two signed-in household owners. */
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
    return res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
  };
  const mine = await owner("mine");
  const theirs = await owner("theirs");
  const get = (path: string, session = mine) => app.request(`/api/v1${path}`, { headers: { Cookie: session } });
  const post = (ref: string, body: string, session = mine, type = "application/json") =>
    app.request(`/api/v1/recipes/${encodeURIComponent(ref)}/versions`, {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": type },
      body,
    });
  const save = (ref: string, body: Version, session = mine) => post(ref, JSON.stringify(body), session);
  return { app, mine, theirs, get, post, save };
}

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

describe("library API", () => {
  test("saving a first Version creates the recipe, which is then read back", async () => {
    const { get, save } = await setup();
    const first = version("first", [], { name: "Toast", maturity: "L1" });
    const res = await save("toast", first);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: versionId(first), seq: 1 });

    const recipe = await get("/recipes/toast");
    expect(recipe.status).toBe(200);
    expect(await recipe.json()).toEqual({
      ref: "toast",
      target: versionId(first),
      seq: 1,
      updatedAt: expect.any(String),
      version: first,
    });
  });

  test("the library lists each recipe by ref name, with title, maturity, and when it moved", async () => {
    const { get, save } = await setup();
    const toast = version("toast", [], { name: "Toast", maturity: "L1" });
    const jam = version("jam", [], { id: "jam" });
    await save("toast", toast);
    await save("jam", jam);
    const res = await get("/library");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      recipes: [
        { ref: "jam", target: versionId(jam), seq: 1, title: "jam", maturity: null, updatedAt: expect.any(String) },
        {
          ref: "toast",
          target: versionId(toast),
          seq: 1,
          title: "Toast",
          maturity: "L1",
          updatedAt: expect.any(String),
        },
      ],
    });
  });

  test("an empty library is an empty list", async () => {
    const { get } = await setup();
    expect(await (await get("/library")).json()).toEqual({ recipes: [] });
  });

  test("a Version is read by its content id", async () => {
    const { get, save } = await setup();
    const first = version("first");
    await save("toast", first);
    const res = await get(`/objects/${versionId(first)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(first);
  });

  test("saving onto the current head moves the ref, and history lists the chain newest first", async () => {
    const { get, save } = await setup();
    const first = version("first");
    const second = version("second", [versionId(first)]);
    await save("toast", first);
    const res = await save("toast", second);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: versionId(second), seq: 2 });

    const history = await get("/recipes/toast/history");
    expect(history.status).toBe(200);
    expect(await history.json()).toEqual({
      versions: [
        { id: versionId(second), version: second },
        { id: versionId(first), version: first },
      ],
    });
  });

  test("saving from a stale parent is a conflict, and the head stays", async () => {
    const { get, save } = await setup();
    const first = version("first");
    const second = version("second", [versionId(first)]);
    await save("toast", first);
    await save("toast", second);
    await problemOf(await save("toast", version("late", [versionId(first)])), 409, "conflict");
    expect(await (await get("/recipes/toast")).json()).toMatchObject({ target: versionId(second), seq: 2 });
  });

  test("a first Version for a recipe that exists is a conflict", async () => {
    const { save } = await setup();
    await save("toast", version("first"));
    await problemOf(await save("toast", version("another")), 409, "conflict");
  });

  test("a second parent the household does not hold is refused, and the head stays", async () => {
    const { get, save } = await setup();
    const first = version("first");
    await save("toast", first);
    const merge = version("merge", [versionId(first), `sha-256:${"a".repeat(64)}`]);
    const body = await problemOf(await save("toast", merge), 422, "validation-failed");
    expect(body).toMatchObject({ errors: [{ pointer: "/body/parents/1" }] });
    expect(await (await get("/recipes/toast")).json()).toMatchObject({ target: versionId(first), seq: 1 });
  });

  test("a ref name with a slash is percent-encoded in the path", async () => {
    const { get, save } = await setup();
    const first = version("first");
    expect((await save("breakfast/toast", first)).status).toBe(201);
    expect(await (await get("/recipes/breakfast%2Ftoast")).json()).toMatchObject({ ref: "breakfast/toast" });
    expect((await get("/recipes/breakfast%2Ftoast/history")).status).toBe(200);
  });

  test("a body that is not a Version is refused with a pointer to what is wrong", async () => {
    const { get, post } = await setup();
    const body = await problemOf(
      await post("toast", JSON.stringify({ ...version("x"), parents: "none" })),
      422,
      "validation-failed",
    );
    expect(body).toMatchObject({ errors: [{ pointer: "/body/parents" }] });
    await problemOf(await get("/recipes/toast"), 404, "not-found");
  });

  test("broken JSON, a wrong content type, and a bad ref name are each refused", async () => {
    const { post, mine } = await setup();
    const good = JSON.stringify(version("x"));
    await problemOf(await post("toast", "{"), 400, "malformed-request");
    await problemOf(await post("toast", good, mine, "text/plain"), 415, "unsupported-media-type");
    const bad = await problemOf(await post("Not A Name", good), 422, "validation-failed");
    expect(bad).toMatchObject({ errors: [{ pointer: "/path/ref" }] });
  });

  test("an unknown recipe or object is not found", async () => {
    const { get } = await setup();
    await problemOf(await get("/recipes/nothing"), 404, "not-found");
    await problemOf(await get("/recipes/Not%20A%20Name"), 404, "not-found");
    await problemOf(await get("/recipes/nothing/history"), 404, "not-found");
    await problemOf(await get(`/objects/sha-256:${"a".repeat(64)}`), 404, "not-found");
  });

  test("another household sees none of it", async () => {
    const { get, save, theirs } = await setup();
    const first = version("first");
    await save("toast", first);
    expect(await (await get("/library", theirs)).json()).toEqual({ recipes: [] });
    await problemOf(await get("/recipes/toast", theirs), 404, "not-found");
    await problemOf(await get("/recipes/toast/history", theirs), 404, "not-found");
    await problemOf(await get(`/objects/${versionId(first)}`, theirs), 404, "not-found");
    expect((await save("toast", version("theirs"), theirs)).status).toBe(201);
    expect(await (await get("/recipes/toast")).json()).toMatchObject({ target: versionId(first) });
  });

  test("without a session, nothing answers", async () => {
    const { get, save } = await setup();
    await problemOf(await get("/library", ""), 401, "unauthorized");
    await problemOf(await save("toast", version("x"), ""), 401, "unauthorized");
  });

  test("the API document describes the five library operations", async () => {
    const { app } = await setup();
    expect(openApiDocument(app).paths).toMatchObject({
      "/api/v1/library": { get: { operationId: "listLibrary" } },
      "/api/v1/recipes/{ref}": { get: { operationId: "getRecipe" } },
      "/api/v1/recipes/{ref}/versions": { post: { operationId: "saveRecipeVersion" } },
      "/api/v1/recipes/{ref}/history": { get: { operationId: "getRecipeHistory" } },
      "/api/v1/objects/{id}": { get: { operationId: "getObject" } },
    });
  });
});

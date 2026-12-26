// Target: apps/api/test/imports.test.ts
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks, MAX_IMPORT_BYTES } from "../src/imports.ts";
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

/** A synthetic Paprika recipe, with invented text: never put a real recipe's prose in a test. */
const recipe = (name: string, uid: string, over: Record<string, unknown> = {}) => ({
  uid,
  name,
  ingredients: "2 slices bread\n1 tablespoon butter",
  directions: "Toast the bread.\nSpread on the butter.",
  ...over,
});

const packed = (value: unknown) => gzipSync(strToU8(JSON.stringify(value)));

const archive = (...recipes: unknown[]) =>
  zipSync(Object.fromEntries(recipes.map((r, i) => [`${String(i).padStart(3, "0")}.paprikarecipe`, packed(r)])));

const two = () => archive(recipe("Toast", "u1"), recipe("Jam", "u2"));

interface Library {
  recipes: { ref: string; title: string; maturity: string; seq: number; target: string }[];
}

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
    const session = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { id, session };
  };
  const mine = await owner("mine");
  const theirs = await owner("theirs");

  const get = (path: string, session = mine.session) => app.request(`/api/v1${path}`, { headers: { Cookie: session } });
  const post = (body: FormData | string, session = mine.session, headers: Record<string, string> = {}) =>
    app.request("/api/v1/imports", {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, ...headers },
      body,
    });
  const upload = (bytes: Uint8Array, session = mine.session) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "export.paprikarecipes"));
    return post(form, session);
  };
  const work = () => runDueJobs(database.migratorUrl, importTasks(database.db));
  /** Uploads, runs the job, and returns the finished import. */
  const imported = async (bytes: Uint8Array, session = mine.session): Promise<unknown> => {
    const res = await upload(bytes, session);
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    await work();
    return (await get(`/imports/${id}`, session)).json();
  };
  const library = async (session = mine.session) =>
    ((await (await get("/library", session)).json()) as Library).recipes;
  return { app, database, mine, theirs, get, post, upload, work, imported, library };
}

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

describe("import API", () => {
  test("an upload is queued, then a job imports it and reports what it did", async () => {
    const { upload, get, work } = await setup();
    const res = await upload(two());
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(await (await get(`/imports/${id}`)).json()).toEqual({
      id,
      status: "queued",
      total: null,
      imported: 0,
      duplicates: 0,
      failures: [],
      recipes: [],
      error: null,
    });
    await work();
    expect(await (await get(`/imports/${id}`)).json()).toEqual({
      id,
      status: "done",
      total: 2,
      imported: 2,
      duplicates: 0,
      failures: [],
      recipes: [
        { ref: "toast", title: "Toast" },
        { ref: "jam", title: "Jam" },
      ],
      error: null,
    });
  });

  test("each recipe becomes an L0 first Version under its own ref", async () => {
    const { imported, library, get } = await setup();
    await imported(two());
    const recipes = await library();
    expect(recipes).toMatchObject([
      { ref: "jam", title: "Jam", maturity: "L0", seq: 1 },
      { ref: "toast", title: "Toast", maturity: "L0", seq: 1 },
    ]);
    expect(await (await get("/recipes/toast")).json()).toMatchObject({
      version: { implementation: { id: "toast-l0" }, parents: [], lock: {} },
    });
  });

  test("keeps the Product and the private source text, linked by provenance, and drops the upload", async () => {
    const { imported, database, mine, get } = await setup();
    await imported(archive(recipe("Toast", "u1", { source: "Example Kitchen", notes: "Use day-old bread." })));
    const rows = await withNamespace(database.db, mine.id, async (tx) => ({
      products: await tx.select().from(schema.products),
      sources: await tx.select().from(schema.sources),
      imports: await tx.select().from(schema.imports),
    }));
    expect(rows.products).toMatchObject([{ id: "toast", body: { id: "toast", name: "Toast" } }]);
    expect(rows.sources).toMatchObject([
      {
        id: "src-toast",
        ref: "toast",
        paprikaUid: "u1",
        body: {
          source: { id: "src-toast", publisher: "Example Kitchen", license_status: "private-source" },
          ingredients: ["2 slices bread", "1 tablespoon butter"],
          directions: ["Toast the bread.", "Spread on the butter."],
          notes: ["Use day-old bread."],
        },
      },
    ]);
    expect(rows.imports).toMatchObject([{ archive: null }]);
    expect(await (await get("/recipes/toast")).json()).toMatchObject({
      version: { implementation: { provenance: { hadPrimarySource: [{ ref: "src-toast" }] } } },
    });
  });

  test("importing the same archive again adds nothing", async () => {
    const { imported, library } = await setup();
    await imported(two());
    const before = await library();
    expect(await imported(two())).toMatchObject({ status: "done", total: 2, imported: 0, duplicates: 2 });
    expect(await library()).toEqual(before);
  });

  test("a uid that repeats within one archive is imported once", async () => {
    const { imported, library } = await setup();
    const bytes = archive(recipe("Toast", "u1"), recipe("Toast again", "u1"));
    expect(await imported(bytes)).toMatchObject({ status: "done", total: 2, imported: 1, duplicates: 1 });
    expect((await library()).map((r) => r.ref)).toEqual(["toast"]);
  });

  test("a recipe edited in Paprika does not overwrite the one already imported", async () => {
    const { imported, library } = await setup();
    await imported(archive(recipe("Toast", "u1")));
    const before = await library();
    const changed = archive(recipe("Toast", "u1", { ingredients: "3 slices bread" }));
    expect(await imported(changed)).toMatchObject({ imported: 0, duplicates: 1 });
    expect(await library()).toEqual(before);
  });

  test("a different recipe with a taken name gets the next free ref", async () => {
    const { imported, library } = await setup();
    await imported(archive(recipe("Toast", "u1")));
    expect(await imported(archive(recipe("Toast", "u1"), recipe("Toast", "u9")))).toMatchObject({
      imported: 1,
      duplicates: 1,
    });
    expect((await library()).map((r) => r.ref)).toEqual(["toast", "toast-2"]);
  });

  test("a ref the household already made by hand is not taken over", async () => {
    const { imported, library, app, mine } = await setup();
    const mineVersion = {
      format: "recipe-graph/1.0",
      implementation: {
        id: "mine",
        name: "Mine",
        params: {},
        produces: [{ port: "out", product: "p" }],
        nodes: [{ id: "water", kind: "input", product: "water", qty: "1 g" }],
        outputs: { out: { from: "water" } },
      },
      parents: [],
      lock: {},
    };
    const saved = await app.request("/api/v1/recipes/toast/versions", {
      method: "POST",
      headers: { Cookie: mine.session, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(mineVersion),
    });
    expect(saved.status).toBe(201);
    expect(await imported(archive(recipe("Toast", "u1")))).toMatchObject({ status: "done", imported: 1 });
    expect(await library()).toMatchObject([
      { ref: "toast", title: "Mine", seq: 1 },
      { ref: "toast-2", title: "Toast", seq: 1 },
    ]);
  });

  test("a recipe that can't be read is reported, and the rest are imported", async () => {
    const { imported, library } = await setup();
    const bytes = archive(recipe("Toast", "u1"), recipe("Empty", "u2", { ingredients: "" }));
    expect(await imported(bytes)).toMatchObject({
      status: "done",
      total: 2,
      imported: 1,
      duplicates: 0,
      failures: [{ index: 1, name: "Empty", reason: "recipe has no ingredients" }],
    });
    expect((await library()).map((r) => r.ref)).toEqual(["toast"]);
  });

  test("a file that is not a Paprika export fails the import, and imports nothing", async () => {
    const { imported, library } = await setup();
    expect(await imported(strToU8("not a zip"))).toMatchObject({
      status: "failed",
      imported: 0,
      error: "not a Paprika export",
    });
    expect(await library()).toEqual([]);
  });

  test("another household has its own imports and library", async () => {
    const { imported, upload, get, library, theirs } = await setup();
    const res = await upload(two());
    const { id } = (await res.json()) as { id: string };
    await problemOf(await get(`/imports/${id}`, theirs.session), 404, "not-found");
    expect(await imported(two(), theirs.session)).toMatchObject({ imported: 2, duplicates: 0 });
    expect((await library(theirs.session)).map((r) => r.ref)).toEqual(["jam", "toast"]);
    expect((await library()).map((r) => r.ref)).toEqual(["jam", "toast"]);
  });

  test("an unknown import, or an id that is not a uuid, is not found", async () => {
    const { get } = await setup();
    await problemOf(await get("/imports/00000000-0000-4000-8000-000000000000"), 404, "not-found");
    await problemOf(await get("/imports/nothing"), 404, "not-found");
  });

  test("an upload without a session, a multipart body, or a file is refused", async () => {
    const { post, upload } = await setup();
    await problemOf(await upload(two(), ""), 401, "unauthorized");
    await problemOf(await post("{}", undefined, { "Content-Type": "application/json" }), 415, "unsupported-media-type");
    const form = new FormData();
    form.set("other", "value");
    const body = await problemOf(await post(form), 422, "validation-failed");
    expect(body).toMatchObject({ errors: [{ pointer: "/body/file" }] });
  });

  test("an archive may be far bigger than other bodies, up to its own limit", async () => {
    const { upload } = await setup();
    expect(MAX_IMPORT_BYTES).toBe(32 * 1_048_576);
    expect((await upload(new Uint8Array(2 * 1_048_576))).status).toBe(202);
    await problemOf(await upload(new Uint8Array(MAX_IMPORT_BYTES)), 413, "payload-too-large");
  });

  test("the API document describes the two import operations", async () => {
    const { app } = await setup();
    expect(openApiDocument(app).paths).toMatchObject({
      "/api/v1/imports": { post: { operationId: "createImport" } },
      "/api/v1/imports/{id}": { get: { operationId: "getImport" } },
    });
  });
});

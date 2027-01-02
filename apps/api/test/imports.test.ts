// Target: apps/api/test/imports.test.ts
import { privateProductId, localReferenceId } from "@honestonions/recipe-schema";
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createApp, MAX_BODY_BYTES } from "../src/app.ts";
import type { AppDeps } from "../src/context.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks, MAX_IMPORT_BYTES } from "../src/imports.ts";
import { openApiDocument } from "../src/openapi.ts";
import type { LocalPageExtractor } from "../src/page-import.ts";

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
async function setup(deps: Pick<AppDeps, "localPageExtractor" | "conversionModel"> = {}) {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const error = vi.fn();
  const app = createApp({ logger: { error }, auth, db: database.db, ...deps });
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
  const capture = (
    id: string,
    bytes: Uint8Array,
    type: string,
    session = mine.session,
    headers: Record<string, string> = {},
  ) =>
    app.request(`/api/v1/imports/${id}/capture`, {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": type, ...headers },
      body: new Uint8Array(bytes),
    });
  return { app, auth, database, mine, theirs, get, post, upload, work, imported, library, capture, error };
}

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

// Signature and marker bytes for the fake local extractor. No real page or decoder.
const photo = new Uint8Array([0xff, 0xd8, 0xff, ...strToU8("SYNTHETIC-IMAGE"), 0xff, 0xd9]);
const pdf = strToU8("%PDF-1.7\nSYNTHETIC-PDF\n%%EOF");
const page = {
  page: 8,
  header: "My beans",
  ingredients: [{ text: "? g SCAN", quantity: "unreadable" as const }],
  steps: ["Stir."],
};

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
    expect(rows.products).toMatchObject([
      {
        id: privateProductId("toast"),
        body: { id: privateProductId("toast"), slug: "toast", name: "Toast" },
      },
    ]);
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

  test("import skips an ambiguous alias and an occupied private ID after a rename", async () => {
    const { imported, database, mine, get } = await setup();
    const held = [
      { id: privateProductId("toast-2"), slug: "renamed", name: "Renamed", aliases: ["toast"] },
      { id: privateProductId("another"), slug: "another", name: "Another", aliases: ["toast"] },
    ];
    await withNamespace(database.db, mine.id, (tx) =>
      tx.insert(schema.products).values(held.map((body) => ({ namespaceId: mine.id, id: body.id, body }))),
    );
    expect(await imported(archive(recipe("Toast", "u1")))).toMatchObject({
      status: "done",
      imported: 1,
      recipes: [{ ref: "toast-3" }],
    });
    expect(await (await get("/recipes/toast-3")).json()).toMatchObject({
      version: { implementation: { produces: [{ product: privateProductId("toast-3") }] } },
    });
    const products = await withNamespace(database.db, mine.id, (tx) =>
      tx.select({ body: schema.products.body }).from(schema.products),
    );
    expect(products.map((row) => row.body)).toEqual(expect.arrayContaining(held));
  });

  test("a ref the household already made by hand is not taken over", async () => {
    const { imported, library, app, mine } = await setup();
    const mineVersion = {
      format: "recipe-graph/2.0",
      implementation: {
        id: "mine",
        name: "Mine",
        params: {},
        produces: [{ port: "out", product: localReferenceId("p", "p") }],
        nodes: [{ id: "water", kind: "input", product: localReferenceId("p", "water"), qty: "1 g" }],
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

  test("a Paprika source URL counts as a duplicate only in the household that imported it", async () => {
    const { app, database, imported, mine, theirs, get } = await setup();
    const url = "https://recipes.example.com/toast";
    const directions = "Spread the household's jam.";
    expect(await imported(archive(recipe("Toast", "u1", { source_url: url, directions })))).toMatchObject({
      status: "done",
      imported: 1,
    });

    const html = `<article itemscope itemtype="https://schema.org/Recipe">
      <h1 itemprop=name>Toast</h1>
      <p itemprop=recipeIngredient>1 slice bread</p>
      <p itemprop=recipeInstructions>Warm the bread.</p>
    </article>`;
    const fetchPage = vi.fn(() => Promise.resolve(html));
    const fromUrl = async (session: string): Promise<unknown> => {
      const response = await app.request("/api/v1/imports/url", {
        method: "POST",
        headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      expect(response.status).toBe(202);
      const { id } = (await response.json()) as { id: string };
      await runDueJobs(database.migratorUrl, importTasks(database.db, { fetchPage }));
      return (await get(`/imports/${id}`, session)).json();
    };

    expect(await fromUrl(mine.session)).toMatchObject({ status: "done", imported: 0, duplicates: 1, recipes: [] });
    expect(fetchPage).not.toHaveBeenCalled();
    await problemOf(await get("/recipes/toast", theirs.session), 404, "not-found");
    expect(await fromUrl(theirs.session)).toMatchObject({
      status: "done",
      imported: 1,
      duplicates: 0,
      recipes: [{ ref: "toast", title: "Toast" }],
    });
    expect(fetchPage).toHaveBeenCalledExactlyOnceWith(url);

    const sources = (id: string) => withNamespace(database.db, id, (tx) => tx.select().from(schema.sources));
    expect(await sources(mine.id)).toMatchObject([{ paprikaUid: "u1", body: { directions: [directions] } }]);
    expect(await sources(theirs.id)).toMatchObject([{ paprikaUid: null, body: { directions: ["Warm the bread."] } }]);
    expect(await (await get("/recipes/toast", theirs.session)).json()).toMatchObject({
      version: { implementation: { nodes: [{ text: "Warm the bread." }] } },
    });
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
    const noBoundary = { "Content-Type": "multipart/form-data" };
    await problemOf(await post("broken", "", noBoundary), 401, "unauthorized");
    await problemOf(await post("broken", undefined, noBoundary), 400, "malformed-request");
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

  test("capture stays disabled and keeps the usual request limit without an injected extractor", async () => {
    const { capture, get } = await setup();
    const id = crypto.randomUUID();
    await problemOf(await capture(id, photo, "image/jpeg"), 409, "conflict");
    await problemOf(await capture(id, new Uint8Array(MAX_BODY_BYTES + 1), "image/jpeg"), 413, "payload-too-large");
    const pending = await get("/imports/reviews");
    expect(pending.headers.has("X-Local-Page-Capture")).toBe(false);
    expect(await pending.json()).toEqual([]);
  });

  test("local capture is offered only to members and rejects a change of user or household before extraction", async () => {
    const extract = vi.fn<LocalPageExtractor>(() => Promise.resolve({ pages: [page] }));
    const { capture, get, database, mine, theirs } = await setup({ localPageExtractor: extract });
    const header = "X-Local-Page-Capture";
    const list = "/imports/reviews";
    expect((await get(list, "")).headers.has(header)).toBe(false);
    const offered = await get(list);
    expect(offered.headers.get("cache-control")).toContain("no-store");
    const scope = offered.headers.get(header);
    expect(scope).toMatch(/^[a-f0-9]{64}$/u);
    const otherScope = (await get(list, theirs.session)).headers.get(header);
    expect(otherScope).toMatch(/^[a-f0-9]{64}$/u);
    const id = crypto.randomUUID();
    const send = (session: string, expected: string) =>
      capture(id, photo, "image/jpeg", session, { [header]: expected });

    await problemOf(await send(theirs.session, scope!), 409, "conflict");
    // A stale offer fails before reading the empty body, which would otherwise give a 400.
    await problemOf(
      await capture(id, new Uint8Array(), "image/jpeg", theirs.session, { [header]: scope! }),
      409,
      "conflict",
    );
    await problemOf(await send(mine.session, ""), 409, "conflict");
    // Keep the same signed-in user, but move them to the first household.
    await database.migrator.query("update member set household_id = $1 where household_id = $2", [mine.id, theirs.id]);
    await problemOf(await send(theirs.session, otherScope!), 409, "conflict");
    await problemOf(await send(theirs.session, scope!), 409, "conflict");
    expect(extract).not.toHaveBeenCalled();
    expect(await (await get(list)).json()).toEqual([]);
    expect((await send(mine.session, scope!)).status).toBe(200);
    expect(extract).toHaveBeenCalledOnce();

    await database.migrator.query("delete from member where household_id = $1", [mine.id]);
    expect((await get(list)).headers.has(header)).toBe(false);
    await problemOf(await send(mine.session, scope!), 404, "not-found");
  });

  test("capture requires a household, stable UUID and bounded bytes matching the declared media type", async () => {
    const extract = vi.fn<LocalPageExtractor>(() => Promise.resolve({ pages: [page] }));
    const { app, capture, get, database, mine, theirs } = await setup({ localPageExtractor: extract });
    const id = crypto.randomUUID();
    await problemOf(await capture(id, photo, "image/jpeg", ""), 401, "unauthorized");
    await database.migrator.query("delete from member where household_id = $1", [theirs.id]);
    await problemOf(await capture(id, photo, "image/jpeg", theirs.session), 404, "not-found");
    await problemOf(await capture("bad-id", photo, "image/jpeg"), 422, "validation-failed");
    await problemOf(await capture(id, new Uint8Array(), "image/jpeg"), 400, "malformed-request");
    await problemOf(await capture(id, photo, "image/svg+xml"), 415, "unsupported-media-type");
    await problemOf(await capture(id, pdf, "image/jpeg"), 415, "unsupported-media-type");
    await problemOf(await capture(id, strToU8("%PDF-"), "application/pdf"), 415, "unsupported-media-type");
    await problemOf(await capture(id, photo, "application/pdf"), 415, "unsupported-media-type");
    await problemOf(await capture(id, strToU8("garbage"), "image/png"), 415, "unsupported-media-type");
    const bytes = new Uint8Array(5 * 1_048_576 + 1);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await problemOf(await capture(id, bytes, "image/png"), 413, "payload-too-large");
    await problemOf(
      await capture(id, bytes, "image/png", undefined, { "Content-Length": "6" }),
      413,
      "payload-too-large",
    );
    const review = await app.request(`/api/v1/imports/${id}/review`, {
      method: "POST",
      headers: { Cookie: mine.session, Origin: ORIGIN, "Content-Type": "application/json" },
      body: " ".repeat(MAX_BODY_BYTES + 1),
    });
    await problemOf(review, 413, "payload-too-large");
    expect(extract).not.toHaveBeenCalled();
    expect(await (await get("/imports/reviews")).json()).toEqual([]);
    expect((await capture(id, bytes.subarray(0, -1), "image/png")).status).toBe(200);
    expect(extract.mock.calls[0]?.[0].bytes.byteLength).toBe(5 * 1_048_576);
  });

  test("a retry after extraction failure or invalid pages stages one complete private PDF without diagnostics", async () => {
    const pages = Array.from({ length: 8 }, (_, i) => ({ ...page, page: i + 1 }));
    const leaked = { ...page, image: "SYNTHETIC-IMAGE" };
    const extract = vi.fn<LocalPageExtractor>().mockRejectedValueOnce(new Error("SYNTHETIC-PDF SCAN"));
    const { capture, get, error, database, mine, theirs } = await setup({ localPageExtractor: extract });
    const id = crypto.randomUUID();
    const send = () => capture(id, pdf, "application/pdf");
    const failures = [await problemOf(await send(), 500, "internal-error")];
    for (const invalid of [
      undefined,
      { pages: [leaked] },
      { pages: [...pages, { ...page, page: 9 }] },
      { pages: [{ ...page, steps: [] }] },
    ]) {
      extract.mockResolvedValueOnce(invalid);
      failures.push(await problemOf(await send(), 422, "validation-failed"));
    }
    extract.mockResolvedValue({ pages });
    failures.push(await problemOf(await capture(id, photo, "image/jpeg"), 422, "validation-failed"));
    expect(JSON.stringify(failures)).not.toMatch(/SYNTHETIC|SCAN/);
    expect(error).not.toHaveBeenCalled();
    await problemOf(await get(`/imports/${id}`), 404, "not-found");
    expect((await send()).status).toBe(200);
    expect(extract).toHaveBeenLastCalledWith({ mediaType: "application/pdf", bytes: pdf, maxPages: 8 });
    const review = await get(`/imports/${id}/review`);
    expect(await review.json()).toHaveLength(8);
    expect(await (await get("/imports/reviews")).json()).toMatchObject([{ id, kind: "pdf" }]);
    const rows = await withNamespace(database.db, mine.id, (tx) => tx.select().from(schema.imports));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("SYNTHETIC-PDF");
    expect(JSON.stringify(rows)).not.toContain(Buffer.from(pdf).toString("base64"));
    expect((await capture(id, pdf, "application/pdf", theirs.session)).status).toBe(200);
    expect(extract).toHaveBeenCalledTimes(failures.length + 2);
  });

  test("review edits stay with the same account and household even for identical pending imports", async () => {
    const { auth, database, mine, theirs, get, capture, library, error } = await setup({
      localPageExtractor: () => Promise.resolve({ pages: [page] }),
    });
    const id = crypto.randomUUID();
    const path = `/imports/${id}/review`;
    const header = "X-Page-Review-Scope";
    // Pending drafts are still reviewable when the operator turns off new captures.
    const app = createApp({ logger: { error }, auth, db: database.db });
    const accept = (session: string, scope: string) =>
      app.request(`/api/v1${path}`, {
        method: "POST",
        headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json", [header]: scope },
        body: JSON.stringify([
          { pageId: "8", line: 1, text: "Black beans" },
          { pageId: "8", line: 2, text: "beans", amount: "50 g" },
          { pageId: "8", line: 3, text: "Stir." },
        ]),
      });
    expect((await get(path)).headers.has(header)).toBe(false);
    for (const session of [mine.session, theirs.session]) {
      expect((await capture(id, photo, "image/jpeg", session)).status).toBe(200);
    }
    const scope = (await get(path)).headers.get(header);
    const otherScope = (await get(path, theirs.session)).headers.get(header);
    expect(scope).toMatch(/^[a-f0-9]{64}$/u);
    expect(otherScope).toMatch(/^[a-f0-9]{64}$/u);
    const review = await app.request(`/api/v1${path}`, { headers: { Cookie: mine.session } });
    expect(review.headers.get(header)).toBe(scope);
    expect(review.headers.has("X-Local-Page-Capture")).toBe(false);
    const malformed = (expected: string) =>
      app.request(`/api/v1${path}`, {
        method: "POST",
        headers: { Cookie: mine.session, Origin: ORIGIN, "Content-Type": "application/json", [header]: expected },
        body: "{",
      });
    await problemOf(await malformed(otherScope!), 409, "conflict");
    await problemOf(await malformed(scope!), 400, "malformed-request");
    await problemOf(await accept(mine.session, ""), 409, "conflict");
    await problemOf(await accept(theirs.session, scope!), 409, "conflict");
    expect(await library(theirs.session)).toEqual([]);

    // The other user joins my household. Neither their previous scope nor mine should apply.
    await database.migrator.query("update member set household_id = $1 where household_id = $2", [mine.id, theirs.id]);
    await problemOf(await accept(theirs.session, otherScope!), 409, "conflict");
    await problemOf(await accept(theirs.session, scope!), 409, "conflict");
    expect(await library()).toEqual([]);
    expect((await accept(mine.session, scope!)).status).toBe(200);
  });

  test("only the staging household can review a photo and accept its corrected lines as one L0", async () => {
    const extract = vi.fn<LocalPageExtractor>(() => Promise.resolve({ pages: [page] }));
    const { app, database, mine, theirs, get, library, capture, error } = await setup({
      localPageExtractor: extract,
      conversionModel: "fake:small",
    });
    const importId = crypto.randomUUID();
    const before = new Date().toISOString().slice(0, 10);
    const send = () => capture(importId, photo, "image/jpeg", mine.session, { "X-Namespace-Id": theirs.id });
    const responses = await Promise.all([send(), send()]);
    const after = new Date().toISOString().slice(0, 10);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ id: importId });
    }
    expect(extract).toHaveBeenCalledOnce();
    expect(extract).toHaveBeenCalledWith({ mediaType: "image/jpeg", bytes: photo, maxPages: 1 });
    expect(await library()).toEqual([]);
    const path = `/imports/${importId}/review`;
    const lines = [
      { pageId: "8", line: 1, text: "Black beans" },
      { pageId: "8", line: 2, text: "beans", amount: "125/2 g" },
      { pageId: "8", line: 3, text: "Stir." },
    ];
    const accept = (input: unknown, session = mine.session) =>
      app.request(`/api/v1${path}`, {
        method: "POST",
        headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    await problemOf(await get(path, ""), 401, "unauthorized");
    await problemOf(await accept(lines, ""), 401, "unauthorized");
    await problemOf(await get(path, theirs.session), 404, "not-found");
    await problemOf(await accept(lines, theirs.session), 404, "not-found");
    expect(await (await get(`/imports/${importId}`)).text()).not.toContain("SCAN");
    await problemOf(await get("/imports/reviews", ""), 401, "unauthorized");
    expect(await (await get("/imports/reviews", theirs.session)).json()).toEqual([]);
    const list = await get("/imports/reviews");
    expect(list.headers.get("cache-control")).toContain("no-store");
    const listed = await list.json();
    expect(listed).toEqual([{ id: importId, title: "My beans", kind: "photo", retrieved: expect.any(String) }]);
    expect([before, after]).toContain((listed as { retrieved: string }[])[0]?.retrieved);
    const pending = await get(path);
    expect(pending.status).toBe(200);
    expect(pending.headers.get("cache-control")).toContain("no-store");
    expect(await pending.json()).toEqual([
      {
        id: "8",
        lines: [
          { source: page.header, text: page.header },
          { source: "? g SCAN", text: null, amount: null },
          { source: "Stir.", text: "Stir." },
        ],
      },
    ]);
    const invalid = [lines[0], { ...lines[1], amount: "2/4 g" }, lines[2]];
    const failure = await problemOf(await accept(invalid), 422, "validation-failed");
    expect(JSON.stringify(failure)).not.toContain("beans");
    await problemOf(await accept(lines.slice(0, 2)), 422, "validation-failed");
    expect(await library()).toEqual([]);
    const saved = await accept(lines);
    expect(saved.status).toBe(200);
    expect(saved.headers.get("cache-control")).toContain("no-store");
    const recipe = { ref: "black-beans", title: "Black beans" };
    expect(await saved.json()).toEqual(recipe);
    expect(await (await accept(lines)).json()).toEqual(recipe);
    await problemOf(await accept([{ ...lines[0], text: "Other" }, ...lines.slice(1)]), 409, "conflict");
    await problemOf(await get(path), 404, "not-found");
    expect(await (await get("/imports/reviews")).json()).toEqual([]);
    expect(await library()).toMatchObject([{ ...recipe, maturity: "L0", seq: 1 }]);
    expect(await (await get("/recipes/black-beans")).json()).toMatchObject({
      version: { implementation: { raw_ingredients: ["125/2 g beans"] } },
    });
    expect(await library(theirs.session)).toEqual([]);
    expect(await (await send()).json()).toEqual({ id: importId });
    expect(extract).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
    const stored = await withNamespace(database.db, mine.id, async (tx) => ({
      conversions: await tx.select().from(schema.conversions),
      imports: await tx.select().from(schema.imports),
      sources: await tx.select().from(schema.sources),
    }));
    expect(stored.conversions).toEqual([]);
    expect(stored.imports).toMatchObject([{ archive: null, status: "done", imported: 1 }]);
    expect(stored.sources).toMatchObject([{ body: { ingredients: ["125/2 g beans"] } }]);
    expect(JSON.stringify(stored)).not.toContain("SYNTHETIC-IMAGE");
    expect(JSON.stringify(stored)).not.toContain(Buffer.from(photo).toString("base64"));
    const convert = await app.request("/api/v1/conversions", {
      method: "POST",
      headers: { Cookie: mine.session, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ ref: recipe.ref }),
    });
    expect(convert.status).toBe(202);
    const { id } = (await convert.json()) as { id: string };
    expect(await (await get(`/conversions/${id}`)).json()).toMatchObject({ ref: recipe.ref, status: "queued" });
  });

  test("the API document describes import operations", async () => {
    const { app } = await setup();
    expect(openApiDocument(app).paths).toMatchObject({
      "/api/v1/imports": { post: { operationId: "createImport" } },
      "/api/v1/imports/{id}": { get: { operationId: "getImport" } },
      "/api/v1/imports/reviews": { get: { operationId: "listPageReviews" } },
      "/api/v1/imports/{id}/capture": { post: { operationId: "capturePage" } },
      "/api/v1/imports/{id}/review": {
        get: { operationId: "getPageReview" },
        post: { operationId: "acceptPageReview" },
      },
    });
  });
});

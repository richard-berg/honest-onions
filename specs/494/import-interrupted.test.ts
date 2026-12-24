// Target: apps/api/test/import-interrupted.test.ts
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { eq } from "drizzle-orm";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const recipe = (name: string, uid: string) => ({
  uid,
  name,
  ingredients: "2 slices bread\n1 tablespoon butter",
  directions: "Toast the bread.\nSpread on the butter.",
});

const archive = (...recipes: unknown[]) =>
  zipSync(Object.fromEntries(recipes.map((r, i) => [`${i}.paprikarecipe`, gzipSync(strToU8(JSON.stringify(r)))])));

const PAGE = `<script type="application/ld+json">${JSON.stringify({
  "@type": "Recipe",
  name: "Soup",
  recipeIngredient: ["1 cup water"],
  recipeInstructions: ["Boil the water."],
})}</script>`;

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
  const headers = { Cookie: session, Origin: ORIGIN };

  const idOf = async (res: Response) => {
    expect(res.status).toBe(202);
    return z.object({ id: z.string() }).parse(await res.json()).id;
  };
  const upload = async (bytes: Uint8Array) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "export.paprikarecipes"));
    return idOf(await app.request("/api/v1/imports", { method: "POST", headers, body: form }));
  };
  const fromUrl = async (url: string) =>
    idOf(
      await app.request("/api/v1/imports/url", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      }),
    );
  // A job that fails throws after it records why; the import row is what these tests read.
  const work = () => runDueJobs(database.migratorUrl, importTasks(db, { fetchPage: () => Promise.resolve(PAGE) }));
  const read = async (path: string): Promise<unknown> =>
    (await app.request(`/api/v1${path}`, { headers: { Cookie: session } })).json();
  const refs = async () =>
    z
      .object({ recipes: z.array(z.object({ ref: z.string() })) })
      .parse(await read("/library"))
      .recipes.map((r) => r.ref);
  /** Makes a queued import look as an earlier job that stopped after storing `recipes` left it. */
  const interrupted = async (total: number, recipes: { ref: string; title: string }[]) => {
    await withNamespace(db, home, async (tx) => {
      const rows = await tx.select().from(schema.imports);
      const queued = rows.find((row) => row.status === "queued");
      if (queued === undefined) throw new Error("no queued import");
      await tx
        .update(schema.imports)
        .set({ status: "running", total, imported: recipes.length, recipes })
        .where(eq(schema.imports.id, queued.id));
    });
  };
  return { db, home, upload, fromUrl, work, read, refs, interrupted };
}

describe("an import that stops partway", () => {
  test("stores each recipe whole or not at all, and lists what it stored", async () => {
    const { db, home, upload, work, read, refs } = await setup();
    // The second recipe's source text can't be stored: its id is taken.
    await withNamespace(db, home, (tx) =>
      tx.insert(schema.sources).values({ namespaceId: home, id: "src-jam", ref: "other", body: {} }),
    );
    const id = await upload(archive(recipe("Toast", "u1"), recipe("Jam", "u2")));
    await work();

    expect(await read(`/imports/${id}`)).toMatchObject({
      status: "failed",
      total: 2,
      imported: 1,
      recipes: [{ ref: "toast", title: "Toast" }],
    });
    expect(await refs()).toEqual(["toast"]);
    const products = await withNamespace(db, home, (tx) => tx.select({ id: schema.products.id }).from(schema.products));
    expect(products).toEqual([{ id: "toast" }]);
    const objects = await withNamespace(db, home, (tx) => tx.select({ id: schema.objects.id }).from(schema.objects));
    expect(objects).toHaveLength(1);
  });

  test("a retry continues, and counts nothing twice", async () => {
    const { upload, work, read, refs, interrupted } = await setup();
    await upload(archive(recipe("Toast", "u1")));
    await work();
    const id = await upload(archive(recipe("Toast", "u1"), recipe("Jam", "u2")));
    await interrupted(2, [{ ref: "toast", title: "Toast" }]);
    await work();

    expect(await read(`/imports/${id}`)).toMatchObject({
      status: "done",
      total: 2,
      imported: 2,
      duplicates: 0,
      recipes: [
        { ref: "toast", title: "Toast" },
        { ref: "jam", title: "Jam" },
      ],
    });
    expect(await refs()).toEqual(["jam", "toast"]);
  });

  test("a retried web import reports the recipe it had stored", async () => {
    const { fromUrl, work, read, refs, interrupted } = await setup();
    await fromUrl("https://example.com/soup");
    await work();
    const id = await fromUrl("https://example.com/soup");
    await interrupted(1, [{ ref: "soup", title: "Soup" }]);
    await work();

    expect(await read(`/imports/${id}`)).toMatchObject({
      status: "done",
      total: 1,
      imported: 1,
      duplicates: 0,
      recipes: [{ ref: "soup", title: "Soup" }],
    });
    expect(await refs()).toEqual(["soup"]);
  });
});

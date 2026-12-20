// Target: apps/api/test/import-recipes.test.ts
import { runDueJobs } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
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

/** A synthetic Paprika recipe, with invented text. */
const recipe = (name: string, uid: string) => ({
  uid,
  name,
  ingredients: "2 slices bread\n1 tablespoon butter",
  directions: "Toast the bread.\nSpread on the butter.",
});
const archive = (...recipes: unknown[]) =>
  zipSync(
    Object.fromEntries(
      recipes.map((r, i) => [`${String(i).padStart(3, "0")}.paprikarecipe`, gzipSync(strToU8(JSON.stringify(r)))]),
    ),
  );

const PAGE_URL = "https://recipes.example.com/toast";
const PAGE = `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Web Toast",
  recipeIngredient: ["2 slices bread"],
  recipeInstructions: [{ "@type": "HowToStep", text: "Toast the bread." }],
})}</script>`;

async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const id = await createHousehold(database.db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(database.db, { expiresAt, householdId: id, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  const session = signUp.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  const tasks = importTasks(database.db, { fetchPage: () => Promise.resolve(PAGE) });
  const finish = async (res: Response) => {
    expect(res.status).toBe(202);
    const created = (await res.json()) as { id: string };
    await runDueJobs(database.migratorUrl, tasks);
    const read = await app.request(`/api/v1/imports/${created.id}`, { headers: { Cookie: session } });
    return (await read.json()) as { recipes: unknown };
  };
  const upload = (bytes: Uint8Array) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "export.paprikarecipes"));
    return app.request("/api/v1/imports", { method: "POST", headers: { Cookie: session, Origin: ORIGIN }, body: form });
  };
  const url = () =>
    app.request("/api/v1/imports/url", {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ url: PAGE_URL }),
    });
  return { finish, upload, url };
}

describe("what an import added", () => {
  test("lists each recipe's ref and title, in the order stored, and none for duplicates", async () => {
    const { finish, upload } = await setup();
    const first = await finish(await upload(archive(recipe("Toast", "u1"), recipe("Jam", "u2"))));
    expect(first.recipes).toEqual([
      { ref: "toast", title: "Toast" },
      { ref: "jam", title: "Jam" },
    ]);
    const again = await finish(await upload(archive(recipe("Toast", "u1"), recipe("Toast", "u3"))));
    expect(again.recipes).toEqual([{ ref: "toast-2", title: "Toast" }]);
  });

  test("lists a web page's recipe, and nothing when the page was already imported", async () => {
    const { finish, url } = await setup();
    expect((await finish(await url())).recipes).toEqual([{ ref: "web-toast", title: "Web Toast" }]);
    expect((await finish(await url())).recipes).toEqual([]);
  });
});

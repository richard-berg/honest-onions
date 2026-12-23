// Target: apps/api/test/import-limits.test.ts
// A Paprika export too large to decompress ends as a failed import the cook can read (#446).
import { runDueJobs } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, expect, test } from "vitest";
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

const packed = (value: unknown) => gzipSync(strToU8(JSON.stringify(value)));

test("an export with an entry past the limit fails, says why, and adds no recipes", async () => {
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

  const small = { uid: "u1", name: "Toast", ingredients: "bread", directions: "Toast the bread." };
  const big = { ...small, uid: "u2", name: "Big Toast", photo_data: "A".repeat(17 * 1_048_576) };
  const zip = zipSync({ "000.paprikarecipe": packed(small), "001.paprikarecipe": packed(big) });
  const form = new FormData();
  form.set("file", new File([new Uint8Array(zip)], "export.paprikarecipes"));
  const posted = await app.request("/api/v1/imports", {
    method: "POST",
    headers: { Cookie: session, Origin: ORIGIN },
    body: form,
  });
  const { id } = (await posted.json()) as { id: string };
  await runDueJobs(database.migratorUrl, importTasks(db));

  const get = async (path: string) => (await app.request(`/api/v1${path}`, { headers: { Cookie: session } })).json();
  expect(await get(`/imports/${id}`)).toMatchObject({
    status: "failed",
    error: "the Paprika export is too large to import",
  });
  expect(await get("/library")).toMatchObject({ recipes: [] });
});

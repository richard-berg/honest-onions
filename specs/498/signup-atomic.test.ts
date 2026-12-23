// Target: apps/api/test/signup-atomic.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** An app, a household, and an invite to join it as a cook. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth });
  const home = await createHousehold(database.db, "mine");
  const token = await createInvite(database.db, { expiresAt: new Date(Date.now() + 3_600_000), householdId: home });
  const signUp = () =>
    app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        name: "Cook",
        email: "cook@example.com",
        password: "correct horse battery",
        invite: token,
      }),
    });
  const count = async (table: '"user"' | "member" | "account") =>
    (await database.migrator.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n;
  const sql = (text: string) => database.migrator.query(text);
  return { signUp, count, sql };
}

describe("a failed sign-up leaves nothing behind", () => {
  test("when the user can't be stored, the invite stays usable", async () => {
    const { signUp, count, sql } = await setup();
    await sql(`alter table "user" add constraint nobody check (email <> 'cook@example.com') not valid`);
    expect((await signUp()).ok).toBe(false);
    expect(await count('"user"')).toBe(0);

    await sql(`alter table "user" drop constraint nobody`);
    expect((await signUp()).status).toBe(200);
    expect(await count("member")).toBe(1);
  });

  test("when the membership can't be stored, no user is left and the invite stays usable", async () => {
    const { signUp, count, sql } = await setup();
    await sql(`alter table member add constraint no_cooks check (role <> 'cook') not valid`);
    expect((await signUp()).ok).toBe(false);
    expect([await count('"user"'), await count("account"), await count("member")]).toEqual([0, 0, 0]);

    await sql(`alter table member drop constraint no_cooks`);
    expect((await signUp()).status).toBe(200);
    expect([await count('"user"'), await count("account"), await count("member")]).toEqual([1, 1, 1]);
  });
});

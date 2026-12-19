// Target: apps/api/test/household.test.ts
import { withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold, seedHousehold } from "../src/household.ts";
import { openApiDocument } from "../src/openapi.ts";

const ORIGIN = "http://localhost";
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const PROBLEMS = "https://honestonions.org/problems/";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** The `name=value` pairs of a response's cookies, as a browser would send them back. */
const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const later = () => new Date(Date.now() + HOUR);

async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const signUp = async (email: string, invite: string) => {
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name: email.split("@")[0], email, password: "correct horse battery", invite }),
    });
    expect(res.status).toBe(200);
    return cookies(res);
  };
  /** A new household and its signed-in owner. */
  const household = async (name: string, email: string) => {
    const id = await createHousehold(database.db, name);
    const invite = await createInvite(database.db, { expiresAt: later(), householdId: id, role: "owner" });
    return { id, session: await signUp(email, invite) };
  };
  const mine = (session: string) => app.request("/api/v1/household", { headers: { Cookie: session } });
  const newInvite = (session: string) =>
    app.request("/api/v1/household/invites", { method: "POST", headers: { Cookie: session, Origin: ORIGIN } });
  return { database, app, signUp, household, mine, newInvite };
}

async function tokenOf(res: Response): Promise<string> {
  expect(res.status).toBe(201);
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || !("token" in body) || typeof body.token !== "string")
    throw new Error("no token");
  return body.token;
}

describe("households", () => {
  test("an owner sees the household and themselves as its owner", async () => {
    const { household, mine } = await setup();
    const { id, session } = await household("Berg", "owner@example.com");
    const res = await mine(session);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id,
      name: "Berg",
      role: "owner",
      members: [{ email: "owner@example.com", name: "owner", role: "owner" }],
    });
  });

  test("an owner's invite signs a new member up into the household as a cook", async () => {
    const { household, signUp, mine, newInvite } = await setup();
    const { id, session } = await household("Berg", "owner@example.com");
    const cook = await signUp("cook@example.com", await tokenOf(await newInvite(session)));
    const res = await mine(cook);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id,
      role: "cook",
      members: [
        { email: "cook@example.com", role: "cook" },
        { email: "owner@example.com", role: "owner" },
      ],
    });
  });

  test("an invite expires after seven days", async () => {
    const { household, newInvite } = await setup();
    const { session } = await household("Berg", "owner@example.com");
    const before = Date.now();
    const res = await newInvite(session);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { expiresAt: string };
    expect(Date.parse(body.expiresAt)).toBeGreaterThanOrEqual(before + WEEK - 1000);
    expect(Date.parse(body.expiresAt)).toBeLessThanOrEqual(Date.now() + WEEK + 1000);
  });

  test("a cook can't create invites", async () => {
    const { household, signUp, newInvite } = await setup();
    const { session } = await household("Berg", "owner@example.com");
    const cook = await signUp("cook@example.com", await tokenOf(await newInvite(session)));
    const res = await newInvite(cook);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ type: `${PROBLEMS}forbidden` });
  });

  test("someone in no household gets a 404 problem", async () => {
    const { database, signUp, mine, newInvite } = await setup();
    const session = await signUp("alone@example.com", await createInvite(database.db, { expiresAt: later() }));
    for (const res of [await mine(session), await newInvite(session)]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ type: `${PROBLEMS}not-found` });
    }
  });

  test("an unauthenticated call is a 401 problem", async () => {
    const { mine, newInvite } = await setup();
    expect((await mine("")).status).toBe(401);
    expect((await newInvite("")).status).toBe(401);
  });

  test("another household's rows are invisible", async () => {
    const { database, household, mine } = await setup();
    const one = await household("One", "one@example.com");
    const two = await household("Two", "two@example.com");
    const names = sql`select name from household`;
    expect((await withNamespace(database.db, one.id, (tx) => tx.execute(names))).rows).toEqual([{ name: "One" }]);
    expect((await withNamespace(database.db, two.id, (tx) => tx.execute(names))).rows).toEqual([{ name: "Two" }]);
    expect((await database.db.execute(names)).rows).toEqual([]);
    expect(await (await mine(two.session)).json()).toMatchObject({
      name: "Two",
      members: [{ email: "two@example.com" }],
    });
  });

  test("the database refuses a role other than owner or cook", async () => {
    const { database, household } = await setup();
    await household("Berg", "owner@example.com");
    await expect(database.migrator.query("update member set role = 'admin'")).rejects.toMatchObject({ code: "23514" });
  });

  test("the OpenAPI document lists the household operations", async () => {
    const { app } = await setup();
    const paths = openApiDocument(app).paths;
    expect(paths?.["/api/v1/household"]?.get?.operationId).toBe("getHousehold");
    expect(paths?.["/api/v1/household/invites"]?.post?.operationId).toBe("createHouseholdInvite");
  });
});

describe("seeding the operator's household", () => {
  test("seeding twice makes one household, and no new invite once it has an owner", async () => {
    const { database, signUp, mine } = await setup();
    const first = await seedHousehold(database.db, { name: "Berg", expiresAt: later() });
    const second = await seedHousehold(database.db, { name: "Berg", expiresAt: later() });
    expect(second.householdId).toBe(first.householdId);
    if (second.token === undefined) throw new Error("no owner invite");
    const session = await signUp("owner@example.com", second.token);
    expect(await (await mine(session)).json()).toMatchObject({ id: first.householdId, role: "owner" });
    expect(await seedHousehold(database.db, { name: "Berg", expiresAt: later() })).toEqual({
      householdId: first.householdId,
      token: undefined,
    });
  });
});

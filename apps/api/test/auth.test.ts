// Target: apps/api/test/auth.test.ts
import { startTestServer, type TestDatabase, type TestServer } from "@honestonions/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { openApiDocument } from "../src/openapi.ts";

const ORIGIN = "http://localhost";
const HOUR = 3_600_000;

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function setup(baseURL = ORIGIN) {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL });
  const app = createApp({ logger: { error: () => undefined }, auth });
  const post = (path: string, body: object, cookie = "") =>
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseURL, Cookie: cookie },
      body: JSON.stringify(body),
    });
  const me = (cookie = "") => app.request("/api/v1/me", { headers: { Cookie: cookie } });
  const invite = (expiresIn = HOUR) => createInvite(database.db, { expiresAt: new Date(Date.now() + expiresIn) });
  return { database, app, post, me, invite };
}

const person = (email = "cook@example.com") => ({ name: "Cook", email, password: "correct horse battery" });

/** The `name=value` pairs of a response's cookies, as a browser would send them back. */
const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const users = async (database: TestDatabase) =>
  (await database.migrator.query<{ email: string }>(`select email from "user" order by email`)).rows.map(
    (row) => row.email,
  );

describe("sign-up is by invite only", () => {
  test("an invited person signs up and is signed in", async () => {
    const { post, me, invite } = await setup();
    const res = await post("/api/auth/sign-up/email", { ...person(), invite: await invite() });
    expect(res.status).toBe(200);
    const mine = await me(cookies(res));
    expect(mine.status).toBe(200);
    expect(await mine.json()).toMatchObject({ email: "cook@example.com", name: "Cook" });
  });

  test("no invite, a made-up invite, and an expired invite are refused", async () => {
    const { database, post, invite } = await setup();
    for (const body of [person(), { ...person(), invite: "made-up" }, { ...person(), invite: await invite(-HOUR) }]) {
      expect((await post("/api/auth/sign-up/email", body)).status).toBe(403);
    }
    expect(await users(database)).toEqual([]);
  });

  test("an invite works once", async () => {
    const { database, post, invite } = await setup();
    const token = await invite();
    expect((await post("/api/auth/sign-up/email", { ...person(), invite: token })).status).toBe(200);
    expect((await post("/api/auth/sign-up/email", { ...person("two@example.com"), invite: token })).status).toBe(403);
    expect(await users(database)).toEqual(["cook@example.com"]);
  });

  test("two sign-ups racing for one invite make one user", async () => {
    const { database, post, invite } = await setup();
    const token = await invite();
    const results = await Promise.all(
      ["a@example.com", "b@example.com"].map(async (email) =>
        post("/api/auth/sign-up/email", { ...person(email), invite: token }),
      ),
    );
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(await users(database)).toHaveLength(1);
  });

  test("a sign-up that fails leaves the invite usable", async () => {
    const { post, invite } = await setup();
    await post("/api/auth/sign-up/email", { ...person(), invite: await invite() });
    const token = await invite();
    const taken = await post("/api/auth/sign-up/email", { ...person(), invite: token });
    expect(taken.ok).toBe(false);
    const short = await post("/api/auth/sign-up/email", { ...person("two@example.com"), password: "x", invite: token });
    expect(short.ok).toBe(false);
    expect((await post("/api/auth/sign-up/email", { ...person("two@example.com"), invite: token })).status).toBe(200);
  });

  test("only the hash of an invite token is stored", async () => {
    const { database, invite } = await setup();
    const token = await invite();
    const { rows } = await database.migrator.query<{ token_hash: string }>("select token_hash from invite");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.token_hash).not.toBe(token);
  });
});

describe("sessions", () => {
  test("sign in, then sign out", async () => {
    const { post, me, invite } = await setup();
    await post("/api/auth/sign-up/email", { ...person(), invite: await invite() });
    const wrong = await post("/api/auth/sign-in/email", { email: "cook@example.com", password: "wrong password" });
    expect(wrong.status).toBe(401);
    const res = await post("/api/auth/sign-in/email", person());
    expect(res.status).toBe(200);
    const session = cookies(res);
    expect((await me(session)).status).toBe(200);
    expect((await post("/api/auth/sign-out", {}, session)).status).toBe(200);
    expect((await me(session)).status).toBe(401);
  });

  test("an expired session is unauthorized", async () => {
    const { database, post, me, invite } = await setup();
    const session = cookies(await post("/api/auth/sign-up/email", { ...person(), invite: await invite() }));
    await database.migrator.query("update session set expires_at = now() - interval '1 minute'");
    expect((await me(session)).status).toBe(401);
  });

  test("the session cookie is HttpOnly, and Secure over https", async () => {
    const http = await setup();
    const plain = await http.post("/api/auth/sign-up/email", { ...person(), invite: await http.invite() });
    expect(plain.headers.getSetCookie().join("\n")).toMatch(/HttpOnly/i);
    const https = await setup("https://honestonions.example");
    const res = await https.post("/api/auth/sign-up/email", { ...person(), invite: await https.invite() });
    expect(res.headers.getSetCookie().join("\n")).toMatch(/; Secure/i);
  });
});

describe("the API knows who is calling", () => {
  test("an unauthenticated call is a 401 problem", async () => {
    const { app } = await setup();
    for (const path of ["/api/v1/me", "/api/v1/anything"]) {
      const res = await app.request(path);
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toBe("application/problem+json");
      expect(await res.json()).toMatchObject({ type: "https://honestonions.org/problems/unauthorized" });
    }
  });

  test("health and the OpenAPI document stay open", async () => {
    const { app } = await setup();
    expect((await app.request("/api/v1/health")).status).toBe(200);
    expect((await app.request("/api/v1/openapi.json")).status).toBe(200);
    expect(openApiDocument(app).paths?.["/api/v1/me"]?.get?.operationId).toBe("getMe");
  });

  test("a handler reads the user from the request context", async () => {
    const { app, post, invite } = await setup();
    app.get("/api/v1/whoami", (c) => c.json({ email: c.var.ctx.user?.email ?? null }));
    const session = cookies(await post("/api/auth/sign-up/email", { ...person(), invite: await invite() }));
    const res = await app.request("/api/v1/whoami", { headers: { Cookie: session } });
    expect(await res.json()).toEqual({ email: "cook@example.com" });
  });
});

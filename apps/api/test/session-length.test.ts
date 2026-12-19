// Target: apps/api/test/session-length.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

test("a family member stays signed in for 90 days", async () => {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth });
  const invite = await createInvite(database.db, { expiresAt: new Date(Date.now() + 3_600_000) });
  const res = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "Cook", email: "cook@example.com", password: "correct horse battery", invite }),
  });
  expect(res.status).toBe(200);
  expect(res.headers.getSetCookie().join("\n")).toContain("Max-Age=7776000");
});

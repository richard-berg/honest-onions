// Target: apps/api/test/cook-clock.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";

const toast = Version.parse({
  format: FORMAT,
  implementation: {
    id: "toast-l0",
    name: "Toast",
    maturity: "L0",
    raw_ingredients: ["2 slices bread"],
    produces: [{ port: "out", product: "toast" }],
    params: {},
    nodes: [{ id: "step-1", kind: "op", technique: "step", text: "Toast the bread." }],
    outputs: { out: { from: "step-1" } },
  },
  parents: [],
  lock: {},
});

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A fresh database with one signed-up household that has started a Cook of the toast. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const household = await createHousehold(database.db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(database.db, { expiresAt, householdId: household, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  expect(signUp.status).toBe(200);
  const session = signUp.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  const id = versionId(toast);
  await putVersion(database.db, household, id, toast);
  await moveRef(database.db, household, { name: "toast", expected: null, target: id });
  const call = (path: string, body?: unknown) =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const started = await call("/api/v1/cooks", { ref: "toast", serveBy: "2026-12-25T18:00:00.000Z" });
  expect(started.status).toBe(201);
  const cook = ((await started.json()) as { id: string }).id;
  const cookOf = async () =>
    (await (await call(`/api/v1/cooks/${cook}`)).json()) as { now?: string; events: { id: string; at: string }[] };
  return { call, cook, cookOf };
}

describe("the server's clock decides when a cook event happened", () => {
  test("recording an event answers the time it was stored with", async () => {
    const { call, cook, cookOf } = await setup();
    const res = await call(`/api/v1/cooks/${cook}/events`, { type: "step-start", node: "step-1" });
    expect(res.status).toBe(201);
    const answered = (await res.json()) as { id: string; at?: string };
    const stored = (await cookOf()).events[0];
    expect(answered).toEqual({ id: stored?.id, at: stored?.at });
  });

  test("a Cook says what time the server has", async () => {
    const { cookOf } = await setup();
    const before = Date.now() - 1000;
    const now = Date.parse((await cookOf()).now ?? "");
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now() + 1000);
  });
});

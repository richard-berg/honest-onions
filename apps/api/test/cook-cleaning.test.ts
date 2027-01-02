// Target: apps/api/test/cook-cleaning.test.ts
// A cleaning the scheduler added is worded for the cook.
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { localReferenceId, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";
const SERVE_BY = "2026-12-25T18:00:00.000Z";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

interface Step {
  node: string;
  text: string;
  ingredients: { name: string; amount: string | null }[];
  recipe: string | null;
}

/** A fresh database with one signed-in household. */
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
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    expect(await putVersion(database.db, household, id, version)).toEqual({ ok: true, id });
    expect(await moveRef(database.db, household, { name: ref, expected: null, target: id })).toMatchObject({
      ok: true,
    });
    return id;
  };
  /** Starts a Cook of `ref` and reads it back. */
  const cook = async (ref: string) => {
    const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
    const started = await app.request("/api/v1/cooks", {
      method: "POST",
      headers,
      body: JSON.stringify({ ref, serveBy: SERVE_BY }),
    });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };
    const res = await app.request(`/api/v1/cooks/${id}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as { steps: Step[] };
  };
  return { store, cook };
}

describe("a cook's cleaning steps (#428)", () => {
  test("words a cleaning the scheduler added", async () => {
    const { store, cook } = await setup();
    const op = (id: string, uses: string, after: string[]) => ({
      id,
      kind: "op",
      technique: localReferenceId("t", "whisk"),
      text: "Whisk.",
      uses: [uses],
      after,
      time: { attention: "active", duration: "1 min" },
    });
    await store(
      "batter",
      Version.parse({
        format: FORMAT,
        implementation: {
          id: "batter",
          name: "Batter",
          produces: [{ port: "out", product: localReferenceId("p", "water") }],
          params: {},
          equipment: {
            first: { type: localReferenceId("e", "whisk") },
            second: { type: localReferenceId("e", "whisk") },
          },
          nodes: [op("wet", "first", []), op("dry", "second", ["wet"])],
          outputs: { out: { from: "dry" } },
        },
        parents: [],
        lock: {},
      }),
    );
    const batter = await cook("batter");
    expect(batter.steps.find((step) => step.node === `clean@${localReferenceId("e", "whisk")}`)).toEqual({
      node: `clean@${localReferenceId("e", "whisk")}`,
      text: "Clean the whisk.",
      ingredients: [],
      recipe: null,
    });
  });
});

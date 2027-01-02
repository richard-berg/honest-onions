// Target: apps/api/test/cook-warnings.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, wrapLibrary } from "@honestonions/engines/core";
import { Bundle, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";

// #336: a Cook's step says what goes wrong short of or past its endpoint.

const ORIGIN = "http://localhost";
const creams = Bundle.parse(
  JSON.parse(readFileSync(new URL("../../../fixtures/recipes/whipped-cream.json", import.meta.url), "utf8")),
);
const wrapped = wrapLibrary(buildLibrary([creams])).versions;

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

interface Step {
  node: string;
  warnings?: string[];
}

/** Stores one fixture recipe for a new household, starts a Cook of it, and reads its steps. */
async function stepsOf(recipe: string): Promise<Step[]> {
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
  const found = wrapped.get(recipe);
  if (found === undefined) throw new Error(`no fixture Version of ${recipe}`);
  const id = versionId(found.version);
  expect(await putVersion(database.db, household, id, found.version)).toEqual({ ok: true, id });
  expect(await moveRef(database.db, household, { name: recipe, expected: null, target: id })).toMatchObject({
    ok: true,
  });
  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
  const started = await app.request("/api/v1/cooks", {
    method: "POST",
    headers,
    // The fixture's chill step is optional: a Cook has it only when the cook includes it.
    body: JSON.stringify({ ref: recipe, serveBy: "2026-12-25T18:00:00.000Z", choose: { cold_tools: "include" } }),
  });
  expect(started.status).toBe(201);
  const { id: cook } = (await started.json()) as { id: string };
  const res = await app.request(`/api/v1/cooks/${cook}`, { headers });
  expect(res.status).toBe(200);
  return ((await res.json()) as { steps: Step[] }).steps;
}

describe("a cook's step warnings", () => {
  test("lists a step's warnings, and leaves a step without any as it was", async () => {
    const steps = await stepsOf("whipped-cream-by-hand");
    expect(steps.find((step) => step.node === "whisk")?.warnings).toEqual(["too far: grainy"]);
    const chill = steps.find((step) => step.node === "chill");
    expect(chill).toBeDefined();
    expect(chill).not.toHaveProperty("warnings");
  });
});

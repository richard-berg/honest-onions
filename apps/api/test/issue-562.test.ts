import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";

const origin = "http://localhost";
const ref = "lemon-salt";
const version = Version.parse({
  format: FORMAT,
  parents: [],
  lock: {},
  implementation: {
    id: ref,
    produces: [{ port: "out", product: ref }],
    params: { batch: { kind: "scale", default: "1 {batch}" } },
    nodes: [
      {
        id: "lemon",
        kind: "input",
        product: "lemon",
        qty: "~1 {lemon}",
        measured: "before",
        equivalent: { qty: "2 [tsp_us]", measured: "after" },
      },
      { id: "salt", kind: "input", product: "salt", qty: "6 g", equivalent: { qty: "1 [tsp_us]" } },
      {
        id: "zest",
        kind: "op",
        technique: "zest",
        in: ["lemon", { from: "salt", qty: "2 g" }],
        text: "Zest {lemon} over {salt}.",
        time: { attention: "active", duration: "1 min" },
      },
      {
        id: "mix",
        kind: "op",
        technique: "mix",
        in: ["zest", { from: "salt", qty: "remainder" }],
        text: "Mix in {salt}.",
        time: { attention: "active", duration: "1 min" },
      },
    ],
    outputs: { out: { from: "mix" } },
  },
});

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function setup() {
  const { db } = await server.freshDatabase();
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: origin });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const householdId = await createHousehold(db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(db, { expiresAt, householdId, role: "owner" });
  const headers = { Origin: origin, "Content-Type": "application/json" };
  const signup = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  expect(signup.status).toBe(200);
  const cookie = signup.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const id = versionId(version);
  expect(await putVersion(db, householdId, id, version)).toEqual({ ok: true, id });
  expect(await moveRef(db, householdId, { name: ref, expected: null, target: id })).toMatchObject({ ok: true });
  return { app, headers: { ...headers, Cookie: cookie } };
}

test("the recipe page keeps the card as written and scales the expansion and groceries", async () => {
  const { app, headers } = await setup();
  const query = new URLSearchParams({ param: "batch=2 {batch}" }).toString();
  const view = await app.request(`/api/v1/recipes/${ref}/view?${query}`, { headers });
  expect(view.status).toBe(200);
  expect(await view.json()).toMatchObject({
    card: expect.stringContaining("about 1 lemon (2 tsp after prep)"),
    expanded: expect.stringContaining("about 2 lemons (4 tsp after prep)"),
    shopping: [
      { product: "lemon", totals: ["2 lemons"], unquantified: [] },
      { product: "salt", totals: ["12 g"], unquantified: [] },
    ],
  });
});

test.each([
  ["1 {batch}", "about 1 lemon (2 tsp after prep)", "2 g"],
  ["2 {batch}", "about 2 lemons (4 tsp after prep)", "4 g"],
])(
  "cook ingredients show both amounts at %s, preserving explicit draws and the remainder",
  async (batch, amount, share) => {
    const { app, headers } = await setup();
    const start = await app.request("/api/v1/cooks", {
      method: "POST",
      headers,
      body: JSON.stringify({ ref, params: { batch }, serveBy: "2026-12-25T18:00:00.000Z" }),
    });
    expect(start.status).toBe(201);
    const { id } = z.object({ id: z.string() }).parse(await start.json());
    const cook = await app.request(`/api/v1/cooks/${id}`, { headers });
    expect(cook.status).toBe(200);
    expect(await cook.json()).toMatchObject({
      steps: [
        {
          node: "zest",
          text: `Zest ${amount} over ${share} of the salt.`,
          ingredients: [
            { name: "lemon", amount },
            { name: "salt", amount: share },
          ],
        },
        { node: "mix", text: "Mix in the rest of the salt.", ingredients: [{ name: "salt", amount: "the rest" }] },
      ],
    });
  },
);

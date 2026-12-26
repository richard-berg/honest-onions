import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Product, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { CookSchema, CreatedCookSchema } from "../src/routes/cooks.ts";

const ORIGIN = "http://localhost";

const salt = Product.parse({
  id: "salt-table",
  name: "table salt",
  conversions: [{ qty: "1 {pinch}", equals: "1/16 [tsp_us]" }],
});

const simmer = (id: string, from: string, qty: string, asNeeded: boolean, previous?: string) => ({
  id,
  kind: "op",
  technique: "simmer",
  text: `Add {${from}}.`,
  time: { attention: "passive", duration: "5 min" },
  in: [...(previous ? [previous] : []), { from, qty, as_needed: asNeeded, interject: { at: "2 min" } }],
});

const soup = Version.parse({
  format: FORMAT,
  implementation: {
    id: "soup",
    produces: [{ port: "out", product: "soup" }],
    params: { volume: { kind: "scale", default: "2 [cup_us]" } },
    nodes: [
      { id: "stock", kind: "input", product: "stock", qty: "2 [cup_us]" },
      { id: "salt", kind: "input", product: salt.id, qty: "2 {pinch}" },
      simmer("start", "stock", "1 [cup_us]", false),
      simmer("thin", "stock", "1/2 [cup_us]", true, "start"),
      simmer("season", "salt", "1/2 {pinch}", true, "thin"),
      simmer("finish", "stock", "remainder", true, "season"),
    ],
    outputs: { out: { from: "finish" } },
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

async function startSoup(volume: string) {
  const { db } = await server.freshDatabase();
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const household = await createHousehold(db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(db, { expiresAt, householdId: household, role: "owner" });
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
  await withNamespace(db, household, (tx) =>
    tx.insert(schema.products).values({ namespaceId: household, id: salt.id, body: salt }),
  );
  const id = versionId(soup);
  expect(await putVersion(db, household, id, soup)).toEqual({ ok: true, id });
  expect(await moveRef(db, household, { name: "soup", expected: null, target: id })).toMatchObject({ ok: true });

  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
  const started = await app.request("/api/v1/cooks", {
    method: "POST",
    headers,
    body: JSON.stringify({ ref: "soup", serveBy: "2026-12-25T18:00:00.000Z", params: { volume } }),
  });
  expect(started.status).toBe(201);
  const cook = CreatedCookSchema.parse(await started.json());
  const res = await app.request(`/api/v1/cooks/${cook.id}`, { headers });
  expect(res.status).toBe(200);
  return CookSchema.parse(await res.json());
}

test.each([
  { volume: "2 [cup_us]", fixed: "1 cup", limit: "up to ½ cup", seasoning: "up to 1 pinch" },
  { volume: "4 [cup_us]", fixed: "2 cups", limit: "up to 1 cup", seasoning: "up to 1 pinch" },
  { volume: "16 [cup_us]", fixed: "8 cups", limit: "up to 4 cups", seasoning: "up to about ¼ tsp" },
])("Cook steps, ingredients and timed additions agree at $volume", async ({ volume, fixed, limit, seasoning }) => {
  const cook = await startSoup(volume);
  expect(cook.timeline.issues).toEqual([]);
  const draw = (node: string, from: string, name: string, amount: string) => ({
    node,
    text: `Add ${amount} of the ${name}.`,
    ingredients: [{ name, amount }],
    additions: [{ from, name, amount }],
  });
  expect(cook.steps).toMatchObject([
    draw("start", "stock", "stock", fixed),
    draw("thin", "stock", "stock", limit),
    draw("season", "salt", "table salt", seasoning),
    draw("finish", "stock", "stock", "up to the rest"),
  ]);
});

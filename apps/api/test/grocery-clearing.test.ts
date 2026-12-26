import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { putVersion } from "../src/objects.ts";
import { GroceryListSchema } from "../src/routes/grocery.ts";

const ORIGIN = "http://localhost";
const sifted = Version.parse({
  format: FORMAT,
  implementation: {
    id: "sift-flour",
    name: "Sift flour",
    produces: [{ port: "out", product: "sifted-flour" }],
    params: {},
    nodes: [
      { id: "flour", kind: "input", product: "flour", qty: "100 g" },
      { id: "sift", kind: "op", technique: "sift", in: ["flour"], text: "Sift." },
    ],
    outputs: { out: { from: "sift" } },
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

/** Both households have the same item ids for a checked bag of flour and a newer unchecked one. */
async function setup() {
  const { db, app: pool } = await server.freshDatabase();
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const mine = await createHousehold(db, "mine");
  const theirs = await createHousehold(db, "theirs");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(db, { expiresAt, householdId: mine, role: "owner" });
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
  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };

  const version = versionId(sifted);
  const item = (ref: string, checked: boolean) => ({
    id: randomUUID(),
    product: "flour",
    text: "Flour",
    checked,
    source: [{ ref, version, params: {}, choose: {} }],
  });
  const old = item("first", true);
  const newer = item("second", false);
  for (const namespaceId of [mine, theirs]) {
    await putVersion(db, namespaceId, version, sifted);
    await withNamespace(db, namespaceId, (tx) =>
      tx.insert(schema.groceryItems).values([
        { namespaceId, ...old },
        { namespaceId, ...newer },
      ]),
    );
  }

  const list = "/api/v1/grocery";
  const path = `${list}/${old.id}`;
  const requests = {
    clear: () => app.request(`${list}/clear-checked`, { method: "POST", headers }),
    delete: () => app.request(path, { method: "DELETE", headers }),
    untick: () => app.request(path, { method: "PATCH", headers, body: JSON.stringify({ checked: false }) }),
  };
  const requestStatus = async (action: keyof typeof requests) => (await requests[action]()).status;
  const blocked = async () =>
    (
      await pool.query(
        "select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      )
    ).rowCount;

  // Hold the original row until both requests are waiting. Without the household lock, an untick
  // behind a deletion can read both items and queue its UPDATE against the soon-to-disappear row.
  const race = async (first: keyof typeof requests, second: keyof typeof requests) => {
    const pending = await withNamespace(db, mine, async (tx) => {
      await tx.select().from(schema.groceryItems).where(eq(schema.groceryItems.id, old.id)).for("update");
      const firstStatus = requestStatus(first);
      await expect.poll(blocked, { timeout: 5000 }).toBe(1);
      const secondStatus = requestStatus(second);
      await expect.poll(blocked, { timeout: 5000 }).toBe(2);
      return [firstStatus, secondStatus];
    });
    const statuses = await Promise.all(pending);
    const otherItems = await withNamespace(db, theirs, (tx) =>
      tx.select().from(schema.groceryItems).orderBy(desc(schema.groceryItems.checked)),
    );
    expect(otherItems).toMatchObject([old, newer]);
    const res = await app.request(list, { headers });
    expect(res.status).toBe(200);
    return { statuses, items: GroceryListSchema.parse(await res.json()).items };
  };
  return { race, old, newer };
}

describe("unticking while removing a checked grocery item", () => {
  test.each(["clear", "delete"] as const)("%s first leaves the newer demand untouched", async (action) => {
    const { race, newer } = await setup();
    const { statuses, items } = await race(action, "untick");
    expect(items).toMatchObject([{ id: newer.id, checked: false, recipes: ["second"], totals: ["100 g"] }]);
    expect(statuses).toEqual([204, 404]);
  });

  test("unticking first keeps the original id and both amounts through clearing", async () => {
    const { race, old } = await setup();
    const { statuses, items } = await race("untick", "clear");
    expect(items).toMatchObject([{ id: old.id, checked: false, totals: ["200 g"] }]);
    expect([...(items[0]?.recipes ?? [])].sort()).toEqual(["first", "second"]);
    expect(statuses).toEqual([204, 204]);
  });
});

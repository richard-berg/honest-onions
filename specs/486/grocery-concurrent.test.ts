// Target: apps/api/test/grocery-concurrent.test.ts
// Adding recipes at the same time keeps every amount, and a Product has one unchecked item (#486).
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, expand, wrapLibrary } from "@honestonions/engines/core";
import { shoppingList } from "@honestonions/engines/scale";
import { Bundle, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";
const DOUGH = "pie-dough-easy";

const pies = Bundle.parse(
  JSON.parse(readFileSync(new URL("../../../fixtures/recipes/pie-dough.json", import.meta.url), "utf8")),
);
const library = buildLibrary([pies]);

interface Item {
  id: string;
  product: string | null;
  checked: boolean;
  totals: string[];
}

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A fresh database with one household that holds the pie dough and its Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const id = await createHousehold(database.db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(database.db, { expiresAt, householdId: id, role: "owner" });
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
  const version = wrapLibrary(library).versions.get(DOUGH)?.version;
  if (version === undefined) throw new Error("no fixture Version");
  await withNamespace(database.db, id, async (tx) => {
    for (const product of pies.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: id, id: product.id, body: product });
  });
  await putVersion(database.db, id, versionId(version), version);
  expect(
    await moveRef(database.db, id, { name: "pie-dough", expected: null, target: versionId(version) }),
  ).toMatchObject({ ok: true });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const add = async () => {
    const res = await send("POST", "/grocery/from-recipe", { ref: "pie-dough" });
    expect(res.status).toBe(201);
  };
  const items = async () => ((await (await send("GET", "/grocery")).json()) as { items: Item[] }).items;
  return { send, add, items };
}

/** Each Product's totals when the pie dough is added `count` times. */
function expected(count: number) {
  const one = expand(library, DOUGH);
  const nodes = Array.from({ length: count }, () => one.nodes).flat();
  const lines = shoppingList({ ...one, nodes, dropped: [] }, library).lines;
  return Object.fromEntries(lines.map((line) => [line.product, [...line.totals]]));
}
const totals = (items: readonly Item[]) => Object.fromEntries(items.map((i) => [String(i.product), i.totals]));
const products = (items: readonly Item[]) => new Set(items.map((i) => i.product)).size;

describe("grocery list: adds at the same time (#486)", () => {
  test("adds to an empty list make one item per Product and keep every amount", async () => {
    const { add, items } = await setup();
    await Promise.all(Array.from({ length: 6 }, add));
    const list = await items();
    expect(list).toHaveLength(products(list));
    expect(totals(list)).toEqual(expected(6));
  });

  test("adds onto existing items keep every amount", async () => {
    const { add, items } = await setup();
    await add();
    await Promise.all(Array.from({ length: 5 }, add));
    const list = await items();
    expect(list).toHaveLength(products(list));
    expect(totals(list)).toEqual(expected(6));
  });

  test("unticking an item takes in the newer unchecked item for its Product", async () => {
    const { add, items, send } = await setup();
    await add();
    const before = await items();
    const [old] = before;
    if (old === undefined) throw new Error("no item");
    expect((await send("PATCH", `/grocery/${old.id}`, { checked: true })).status).toBe(204);
    await add();
    expect((await send("PATCH", `/grocery/${old.id}`, { checked: false })).status).toBe(204);
    const same = (await items()).filter((i) => i.product === old.product);
    expect(same.map((i) => [i.id, i.checked, i.totals])).toEqual([[old.id, false, expected(2)[String(old.product)]]]);
  });
});

// Target: apps/api/test/grocery.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, expand, wrapLibrary } from "@honestonions/engines/core";
import { shoppingList } from "@honestonions/engines/scale";
import { Bundle, Version, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { openApiDocument } from "../src/openapi.ts";

const ORIGIN = "http://localhost";
const PROBLEMS = "https://honestonions.org/problems/";
const DOUGH = "pie-dough-easy";
const PIE = "apple-pie-pecan-bourbon-caramel";

const pies = Bundle.parse(
  JSON.parse(readFileSync(new URL("../../../fixtures/recipes/pie-dough.json", import.meta.url), "utf8")),
);
const library = buildLibrary([pies]);
const wrapped = wrapLibrary(library).versions;
const versionOf = (id: string) => {
  const found = wrapped.get(id);
  if (found === undefined) throw new Error(`no fixture Version of ${id}`);
  return found.version;
};

/** The shopping lines of these recipes' expansions taken together, which is what merging means. */
const together = (...ids: string[]) =>
  shoppingList(
    { ...expand(library, DOUGH), nodes: ids.flatMap((id) => expand(library, id).nodes), dropped: [] },
    library,
  ).lines;

interface Item {
  id: string;
  product: string | null;
  text: string;
  checked: boolean;
  totals: string[];
  unquantified: string[];
  recipes: string[];
}

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A fresh database with two households; the first holds the apple pie, its dough, an L0 recipe, and their Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const owner = async (name: string) => {
    const id = await createHousehold(database.db, name);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const invite = await createInvite(database.db, { expiresAt, householdId: id, role: "owner" });
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: "correct horse battery", invite }),
    });
    expect(res.status).toBe(200);
    const session = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { id, session };
  };
  const mine = await owner("mine");
  const theirs = await owner("theirs");
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    await putVersion(database.db, mine.id, id, version);
    expect(await moveRef(database.db, mine.id, { name: ref, expected: null, target: id })).toMatchObject({ ok: true });
  };
  await withNamespace(database.db, mine.id, async (tx) => {
    for (const product of pies.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: mine.id, id: product.id, body: product });
  });
  await store("pie-dough", versionOf(DOUGH));
  await store("apple-pie", versionOf(PIE));
  await store(
    "toast",
    Version.parse({
      format: pies.format,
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
    }),
  );
  const send = (method: string, path: string, body?: unknown, session = mine.session) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const items = async (session = mine.session) => {
    const res = await send("GET", "/grocery", undefined, session);
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: Item[] }).items;
  };
  const addRecipe = async (ref: string, body: object = {}) => {
    const res = await send("POST", "/grocery/from-recipe", { ref, ...body });
    expect(res.status).toBe(201);
    return ((await res.json()) as { ids: string[] }).ids;
  };
  const addText = async (text: string) => {
    const res = await send("POST", "/grocery", { text });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  return { app, mine, theirs, send, items, addRecipe, addText };
}

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

const byProduct = (items: Item[]) =>
  Object.fromEntries(items.map((i) => [String(i.product), { totals: i.totals, unquantified: i.unquantified }]));
const expected = (lines: ReturnType<typeof together>) =>
  Object.fromEntries(
    lines.map((l) => [l.product, { totals: [...l.totals], unquantified: l.unquantified.map((u) => u.text) }]),
  );

describe("grocery list API", () => {
  test("adds a recipe's shopping list, one unchecked item per Product", async () => {
    const { items, addRecipe } = await setup();
    const ids = await addRecipe("pie-dough");
    const list = await items();
    expect(list.map((i) => i.id).sort()).toEqual([...ids].sort());
    expect(byProduct(list)).toEqual(expected(together(DOUGH)));
    expect(list.every((i) => !i.checked && i.recipes.join() === "pie-dough")).toBe(true);
    for (const item of list) expect(item.text).not.toBe("");
  });

  test("merges lines with the same Product across recipes, through the shopping list's own totals", async () => {
    const { items, addRecipe } = await setup();
    await addRecipe("pie-dough");
    const first = await items();
    await addRecipe("apple-pie");
    await addRecipe("pie-dough");
    const list = await items();
    expect(byProduct(list)).toEqual(expected(together(DOUGH, PIE, DOUGH)));
    expect(new Set(list.map((i) => i.product)).size).toBe(list.length);
    const shared = first[0];
    expect(list.find((i) => i.product === shared?.product)?.id).toBe(shared?.id);
    expect([...(list.find((i) => i.product === shared?.product)?.recipes ?? [])].sort()).toEqual([
      "apple-pie",
      "pie-dough",
    ]);
  });

  test("uses the chosen params", async () => {
    const { items, addRecipe } = await setup();
    const impl = versionOf(PIE).implementation;
    const name = Object.keys(impl.params)[0] ?? "";
    const value = "3 {pie}";
    await addRecipe("apple-pie", { params: { [name]: value } });
    const scaled = shoppingList(expand(library, PIE, { params: { [name]: value } }), library).lines;
    expect(byProduct(await items())).toEqual(expected(scaled));
    expect(expected(scaled)).not.toEqual(expected(together(PIE)));
  });

  test("a checked item stays as it is, and a later add starts a new one", async () => {
    const { items, addRecipe, send } = await setup();
    await addRecipe("pie-dough");
    const [first] = await items();
    expect((await send("PATCH", `/grocery/${first?.id}`, { checked: true })).status).toBe(204);
    await addRecipe("pie-dough");
    const same = (await items()).filter((i) => i.product === first?.product);
    expect(same.map((i) => i.checked).sort()).toEqual([false, true]);
    expect(same.find((i) => i.checked)).toEqual({ ...first, checked: true });
    expect((await send("PATCH", `/grocery/${first?.id}`, { checked: false })).status).toBe(204);
    expect((await items()).find((i) => i.id === first?.id)?.checked).toBe(false);
  });

  test("manual items are free text, and are never merged", async () => {
    const { items, addText } = await setup();
    const a = await addText("paper towels");
    await addText("paper towels");
    const list = await items();
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      id: a,
      product: null,
      text: "paper towels",
      checked: false,
      totals: [],
      unquantified: [],
      recipes: [],
    });
  });

  test("deletes one item, and clears the checked ones", async () => {
    const { items, addText, send } = await setup();
    const a = await addText("a");
    const b = await addText("b");
    const c = await addText("c");
    expect((await send("DELETE", `/grocery/${a}`)).status).toBe(204);
    expect((await items()).map((i) => i.id)).toEqual([b, c]);
    await send("PATCH", `/grocery/${b}`, { checked: true });
    expect((await send("POST", "/grocery/clear-checked")).status).toBe(204);
    expect((await items()).map((i) => i.id)).toEqual([c]);
  });

  test("one household never sees or changes another's list", async () => {
    const { items, addText, send, theirs } = await setup();
    const id = await addText("mine only");
    expect(await items(theirs.session)).toEqual([]);
    await problemOf(await send("PATCH", `/grocery/${id}`, { checked: true }, theirs.session), 404, "not-found");
    await problemOf(await send("DELETE", `/grocery/${id}`, undefined, theirs.session), 404, "not-found");
    await send("POST", "/grocery/clear-checked", undefined, theirs.session);
    expect(await items()).toHaveLength(1);
  });

  test("refuses what it can't add", async () => {
    const { send, items } = await setup();
    await problemOf(await send("POST", "/grocery", { text: "  " }), 422, "validation-failed");
    await problemOf(await send("POST", "/grocery/from-recipe", { ref: "no-such" }), 404, "not-found");
    const l0 = await send("POST", "/grocery/from-recipe", { ref: "toast" });
    expect(await problemOf(l0, 422, "validation-failed")).toMatchObject({ errors: [{ pointer: "/body/ref" }] });
    const bad = await send("POST", "/grocery/from-recipe", { ref: "apple-pie", params: { nope: "1" } });
    expect(await problemOf(bad, 422, "validation-failed")).toMatchObject({ errors: [{ pointer: "/body/params" }] });
    await problemOf(await send("PATCH", "/grocery/not-a-uuid", { checked: true }), 404, "not-found");
    expect(await items()).toEqual([]);
  });

  test("needs a session", async () => {
    const { app } = await setup();
    await problemOf(await app.request("/api/v1/grocery"), 401, "unauthorized");
  });

  test("is in the OpenAPI document", async () => {
    const { app } = await setup();
    const paths = openApiDocument(app).paths ?? {};
    expect(Object.keys(paths)).toEqual(
      expect.arrayContaining([
        "/api/v1/grocery",
        "/api/v1/grocery/from-recipe",
        "/api/v1/grocery/clear-checked",
        "/api/v1/grocery/{id}",
      ]),
    );
  });
});

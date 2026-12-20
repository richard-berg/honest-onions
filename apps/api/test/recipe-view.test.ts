// Target: apps/api/test/recipe-view.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, wrapLibrary } from "@honestonions/engines/core";
import { Bundle, DRAFT_FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { openApiDocument } from "../src/openapi.ts";
import { loadRecipe } from "../src/recipes.ts";

const ORIGIN = "http://localhost";
const PROBLEMS = "https://honestonions.org/problems/";
const PIE = "apple-pie-pecan-bourbon-caramel";
const DOUGH = "pie-dough-easy";

const pies = Bundle.parse(
  JSON.parse(readFileSync(new URL("../../../fixtures/recipes/pie-dough.json", import.meta.url), "utf8")),
);
const wrapped = wrapLibrary(buildLibrary([pies])).versions;
const versionOf = (id: string) => {
  const found = wrapped.get(id);
  if (found === undefined) throw new Error(`no fixture Version of ${id}`);
  return found;
};

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A fresh database where the first of two households holds the apple pie, its dough, and their Products. */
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
    expect(await putVersion(database.db, mine.id, id, version)).toEqual({ ok: true, id });
    expect(await moveRef(database.db, mine.id, { name: ref, expected: null, target: id })).toMatchObject({ ok: true });
    return id;
  };
  await withNamespace(database.db, mine.id, async (tx) => {
    for (const product of pies.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: mine.id, id: product.id, body: product });
  });
  const doughId = await store("pie-dough", versionOf(DOUGH).version);
  const pieId = await store("apple-pie", versionOf(PIE).version);
  const view = (query = "", ref = "apple-pie", session = mine.session) =>
    app.request(`/api/v1/recipes/${ref}/view${query}`, { headers: { Cookie: session } });
  return { app, database, mine, theirs, store, view, doughId, pieId };
}

interface View {
  ref: string;
  target: string;
  title: string;
  maturity: string | null;
  params: { name: string; kind: string; default: string; value: string }[];
  choices: { path: string; options: string[]; option: string; by: string }[];
  card: string;
  expanded: string | null;
  shopping: { product: string; name: string; totals: string[]; unquantified: string[] }[];
  issues: string[];
}

const viewOf = async (res: Response): Promise<View> => {
  expect(res.status).toBe(200);
  return (await res.json()) as View;
};

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

describe("loadRecipe", () => {
  test("loads a Version with its locked sub-recipes and the household's Products", async () => {
    const { database, mine, pieId } = await setup();
    const loaded = await loadRecipe(database.db, mine.id, pieId);
    expect(loaded?.root).toBe(PIE);
    expect(loaded?.version.implementation.id).toBe(PIE);
    expect([...(loaded?.library.implementations.keys() ?? [])].sort()).toEqual([PIE, DOUGH].sort());
    expect(loaded?.library.products.get("pie-dough")).toBeDefined();
  });

  test("takes a sub-recipe's locked Version, not the head of its ref", async () => {
    const { database, mine, pieId, doughId } = await setup();
    const dough = versionOf(DOUGH).version;
    const next = Version.parse({
      ...dough,
      implementation: { ...dough.implementation, name: "A newer dough" },
      parents: [doughId],
    });
    const nextId = versionId(next);
    await putVersion(database.db, mine.id, nextId, next);
    await moveRef(database.db, mine.id, { name: "pie-dough", expected: doughId, target: nextId });
    const loaded = await loadRecipe(database.db, mine.id, pieId);
    expect(loaded?.library.implementations.get(DOUGH)?.name).toBe(dough.implementation.name);
  });

  test("is undefined for a Version the household doesn't hold", async () => {
    const { database, theirs, pieId } = await setup();
    expect(await loadRecipe(database.db, theirs.id, pieId)).toBeUndefined();
  });

  test("reports a locked Version the household doesn't hold", async () => {
    const { database, mine } = await setup();
    const pie = versionOf(PIE).version;
    const missing = `sha-256:${"0".repeat(64)}`;
    const orphan = Version.parse({ ...pie, lock: { dough: missing } });
    const id = versionId(orphan);
    await putVersion(database.db, mine.id, id, orphan);
    const loaded = await loadRecipe(database.db, mine.id, id);
    expect(loaded?.issues).toContainEqual(expect.stringContaining(`locked to unknown Version ${missing}`));
  });
});

describe("the recipe view", () => {
  test("shows the card, the expansion, the params, the choices, and the shopping list", async () => {
    const { view, pieId } = await setup();
    const body = await viewOf(await view());
    expect(body).toMatchObject({
      ref: "apple-pie",
      target: pieId,
      title: versionOf(PIE).version.implementation.name,
      maturity: versionOf(PIE).version.implementation.maturity ?? null,
      params: [{ name: "pies", kind: "scale", default: "1 {pie}", value: "1 {pie}" }],
      choices: [{ path: "syrup", options: ["maple", "sorghum"], option: "maple", by: "default" }],
      issues: [],
    });
    expect(body.card).toContain(PIE);
    expect(body.expanded).toContain("expanded (scale ×1)");
    expect(body.shopping.length).toBeGreaterThan(0);
    expect(body.shopping.map((line) => line.product)).toContain("butter-unsalted");
  });

  test("scales to a param and takes the cook's choice", async () => {
    const { view } = await setup();
    const one = await viewOf(await view());
    const query = `?param=${encodeURIComponent("pies=2 {pie}")}&choose=${encodeURIComponent("syrup=sorghum")}`;
    const two = await viewOf(await view(query));
    expect(two.expanded).toContain("expanded (scale ×2)");
    expect(two.params).toEqual([{ name: "pies", kind: "scale", default: "1 {pie}", value: "2 {pie}" }]);
    expect(two.choices).toEqual([{ path: "syrup", options: ["maple", "sorghum"], option: "sorghum", by: "cook" }]);
    const butter = (body: View) => body.shopping.find((line) => line.product === "butter-unsalted")?.totals;
    expect(butter(two)).not.toEqual(butter(one));
    // The card is the recipe as written, at any scale.
    expect(two.card).toBe(one.card);
  });

  test("an unknown option is an issue, not a failure", async () => {
    const { view } = await setup();
    const body = await viewOf(await view(`?choose=${encodeURIComponent("syrup=honey")}`));
    expect(body.issues).toContain("syrup: unknown option honey");
  });

  test.each([
    ["param", "pies=banana"],
    ["param", "pies=2/4"],
    ["param", "pies"],
    ["param", "nope=1"],
    ["choose", "syrup"],
  ])("refuses ?%s=%s", async (key, value) => {
    const { view } = await setup();
    const body = await problemOf(await view(`?${key}=${encodeURIComponent(value)}`), 400, "validation-failed");
    expect(body).toMatchObject({ errors: [{ pointer: `/query/${key}`, code: "custom" }] });
  });

  test("an L0 recipe shows its raw lines and nothing expanded", async () => {
    const { view, store } = await setup();
    const raw = Version.parse({
      format: DRAFT_FORMAT,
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
    await store("toast", raw);
    const body = await viewOf(await view("", "toast"));
    expect(body.maturity).toBe("L0");
    expect(body.card).toContain("2 slices bread");
    expect(body.expanded).toBeNull();
    expect(body.shopping).toEqual([]);
    expect(body.choices).toEqual([]);
  });

  test("another household's recipe, and a ref nobody holds, are not found", async () => {
    const { view, theirs } = await setup();
    await problemOf(await view("", "apple-pie", theirs.session), 404, "not-found");
    await problemOf(await view("", "no-such-recipe"), 404, "not-found");
  });

  test("needs a session", async () => {
    const { view } = await setup();
    await problemOf(await view("", "apple-pie", ""), 401, "unauthorized");
  });

  test("is in the OpenAPI document", async () => {
    const { app } = await setup();
    const paths = openApiDocument(app).paths ?? {};
    expect(paths["/api/v1/recipes/{ref}/view"]?.get?.operationId).toBe("viewRecipe");
  });
});

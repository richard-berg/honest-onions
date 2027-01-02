// Target: apps/api/test/unusable-version.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { implementationId, localReferenceId, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, getVersion, moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const recipe = (implementation: Record<string, unknown>, lock: Record<string, string> = {}) =>
  Version.parse({
    format: FORMAT,
    implementation: {
      id: "soup",
      params: {},
      produces: [{ port: "out", product: localReferenceId("p", "soup") }],
      nodes: [{ id: "water", kind: "input", product: localReferenceId("p", "water"), qty: "1 g" }],
      outputs: { out: { from: "water" } },
      ...implementation,
    },
    parents: [],
    lock,
  });

const badDefault = recipe({ params: { pots: { kind: "scale", default: "lots" } } });
const bindCycle = recipe({
  nodes: [
    {
      id: "stock",
      kind: "use",
      product: localReferenceId("p", "stock"),
      qty: "1 g",
      measured: "after",
      select: { buy: {} },
      bind: { bones: { from: "mix" } },
    },
    { id: "mix", kind: "op", technique: localReferenceId("t", "stir"), text: "Stir.", in: ["stock"] },
  ],
  outputs: { out: { from: "mix" } },
});
const unheldLock = recipe(
  {
    nodes: [
      {
        id: "stock",
        kind: "use",
        product: localReferenceId("p", "stock"),
        qty: "1 g",
        measured: "after",
        select: { implementation: "stock" },
      },
    ],
    outputs: { out: { from: "stock" } },
  },
  { stock: `sha-256:${"a".repeat(64)}` },
);

const View = z.object({ expanded: z.string().nullable(), issues: z.array(z.string()), graph: z.unknown() });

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
  const cookie = signUp.headers
    .getSetCookie()
    .map((part) => part.split(";")[0])
    .join("; ");
  const post = (path: string, body: unknown) =>
    app.request(`/api/v1${path}`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const view = (ref: string) => app.request(`/api/v1/recipes/${ref}/view`, { headers: { Cookie: cookie } });
  /** Stores a Version the way an older server did, without the save route's checks. */
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    await putVersion(database.db, household, id, version);
    await moveRef(database.db, household, { name: ref, expected: null, target: id });
  };
  return { database, household, post, view, store };
}

const water = { id: "water", kind: "input", product: localReferenceId("p", "water"), qty: "1 g" };
const unknownParam = recipe({ nodes: [{ ...water, qty: "$missing" }] });
const stateParam = recipe({
  params: { texture: { kind: "state", default: "smooth" } },
  nodes: [{ ...water, qty: "$texture" }],
});
const noGuestCount = recipe({ nodes: [{ ...water, qty: "1 g per {guest}" }] });
const missingOption = recipe({
  nodes: [{ id: "water", kind: "choice", default: "warm", options: { cold: { product: water.product, qty: "1 g" } } }],
});
const duplicateId = recipe({ nodes: [water, { ...water, qty: "2 g" }] });

const absentDraw = recipe({
  nodes: [
    {
      id: "water",
      kind: "choice",
      default: "include",
      options: { include: { product: water.product, qty: "1 g" }, omit: { inline: [], result: { absent: true } } },
    },
    { id: "stir", kind: "op", technique: localReferenceId("t", "stir"), text: "Stir.", in: ["water"] },
  ],
  outputs: { out: { from: "stir" } },
});
const cases = [
  ["a required draw from a possibly absent choice", absentDraw, "/implementation/nodes"],
  ["an undeclared quantity param", unknownParam, "/implementation/nodes/0"],
  ["a state param used as an amount", stateParam, "/implementation/nodes/0"],
  ["a rate with no matching param", noGuestCount, "/implementation/nodes/0"],
  ["a choice without its default option", missingOption, "/implementation/nodes/0"],
  ["a duplicate node id", duplicateId, "/implementation/nodes/1"],
  ["a NUL in the Version message", { ...recipe({}), meta: { message: "test\u0000" } }, ""],
  ["a scale param whose default isn't a quantity", badDefault, "/implementation/params/pots/default"],
  ["a cycle through a use's bind", bindCycle, "/implementation/nodes"],
  ["a Lock naming a Version the household doesn't hold", unheldLock, "/lock/stock"],
] as const;

describe("a Version the engines can't use", () => {
  test.each(cases)("the save route refuses %s, and stores nothing", async (_, version, pointer) => {
    const { database, household, post } = await setup();
    const res = await post("/recipes/soup/versions", version);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      type: "https://honestonions.org/problems/validation-failed",
      errors: expect.arrayContaining([expect.objectContaining({ pointer: `/body${pointer}` })]),
    });
    expect(await getVersion(database.db, household, versionId(version))).toBeUndefined();
    expect(await getRef(database.db, household, "soup")).toBeUndefined();
  });

  test.each(cases)("sync push refuses %s", async (_, version, pointer) => {
    const { database, household, post } = await setup();
    const res = await post("/sync/push", { objects: [{ id: versionId(version), body: version }], refs: [] });
    expect(res.status).toBe(422);
    // A missing dependency keeps the pointer sync push already answers with.
    const expected = version === unheldLock ? "/body/objects/0/body" : `/body/objects/0/body${pointer}`;
    expect(await res.json()).toMatchObject({
      errors: expect.arrayContaining([expect.objectContaining({ pointer: expected })]),
    });
    expect(await getVersion(database.db, household, versionId(version))).toBeUndefined();
  });

  test("the save route checks every Lock key, including unselected recipe options, against held Versions", async () => {
    const { database, household, post, store } = await setup();
    const product = localReferenceId("p", "stock");
    const stock = recipe({ id: "stock", produces: [{ port: "out", product }] });
    const wrong = recipe({ id: "broth" });
    await store("stock", stock);
    await store("broth", wrong);
    const option = { product, qty: "1 g", measured: "after" };
    const parent = (lock: Record<string, string>, version = implementationId(FORMAT, stock.implementation)) =>
      recipe(
        {
          nodes: [
            {
              id: "base",
              kind: "choice",
              default: "bought",
              options: {
                bought: { ...option, select: { buy: {} } },
                made: { ...option, select: { implementation: "stock", version } },
              },
            },
          ],
          outputs: { out: { from: "base" } },
        },
        lock,
      );
    const valid = { "base:made": versionId(stock) };
    for (const [body, key] of [
      [parent({}), "base:made"],
      [parent({ "base:made": versionId(wrong) }), "base:made"],
      [parent(valid, versionId(stock)), "base:made"],
      [parent({ ...valid, "base:bought": versionId(stock) }), "base:bought"],
      [parent({ ...valid, "a/b~c": versionId(stock) }), "a~1b~0c"],
    ] as const) {
      const res = await post("/recipes/soup/versions", body);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({
        type: "https://honestonions.org/problems/validation-failed",
        errors: [{ pointer: `/body/lock/${key}`, code: "custom" }],
      });
      expect(await getVersion(database.db, household, versionId(body))).toBeUndefined();
      expect(await getRef(database.db, household, "soup")).toBeUndefined();
    }
    expect((await post("/recipes/soup/versions", parent(valid))).status).toBe(201);
  });

  test("a sound recipe still saves and views", async () => {
    const { post, view } = await setup();
    const sound = recipe({ params: { pots: { kind: "scale", default: "1 {pot}" } } });
    expect((await post("/recipes/soup/versions", sound)).status).toBe(201);
    const res = await view("soup");
    expect(res.status).toBe(200);
    expect(View.parse(await res.json()).expanded).not.toBeNull();
  });

  test.each([
    ["an unmatched rate", noGuestCount, "no param counted in {guest}"],
    ["a missing option", missingOption, 'default "warm" is not an option'],
    ["a duplicate node id", duplicateId, "duplicate node id"],
    ["a bad param default", badDefault, "pots"],
    ["a cycle through a bind", bindCycle, "cycle"],
  ])("view answers 200 for a stored recipe with %s, and says what's wrong", async (_, version, word) => {
    const { view, store } = await setup();
    await store("soup", version);
    const res = await view("soup");
    expect(res.status).toBe(200);
    const body = View.parse(await res.json());
    expect(body.expanded).toBeNull();
    expect(body.graph).toBeNull();
    expect(body.issues.join("\n")).toContain(word);
  });

  test.each([
    ["a bad param default", badDefault, "pots"],
    ["a cycle through a bind", bindCycle, "cycle"],
  ])("checking a draft with %s answers 200 with the issue", async (_, version, word) => {
    const { post, store } = await setup();
    await store("soup", recipe({}));
    const res = await post("/recipes/soup/check", version);
    expect(res.status).toBe(200);
    expect(
      z
        .object({ issues: z.array(z.string()) })
        .parse(await res.json())
        .issues.join("\n"),
    ).toContain(word);
  });
});

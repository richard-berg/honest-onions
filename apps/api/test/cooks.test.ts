// Target: apps/api/test/cooks.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  resolveEquipment,
  wrapLibrary,
} from "@honestonions/engines/core";
import { schedule, stationDataOf } from "@honestonions/engines/schedule";
import { Bundle, FORMAT, EquipmentSnapshot, EquipmentTypes, Version, versionId } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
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
  const call = (path: string, body?: unknown, session = mine.session) =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const start = async (over: Record<string, unknown> = {}) => {
    const res = await call("/api/v1/cooks", { ref: "apple-pie", serveBy: SERVE_BY, ...over });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const cookOf = async (id: string) => {
    const res = await call(`/api/v1/cooks/${id}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Cook;
  };
  return { app, database, mine, theirs, store, call, start, cookOf, doughId, pieId };
}

const SERVE_BY = "2026-12-25T18:00:00.000Z";

interface Cook {
  id: string;
  ref: string;
  version: string;
  title: string;
  params: Record<string, string>;
  choose: Record<string, string>;
  serveBy: string;
  mode: string;
  kitchen: string;
  timeline: { mode: string; tasks: { node: string; start: number; end: number }[]; goals: unknown; issues: string[] };
  events: { id: string; type: string; node: string | null; text: string | null; at: string }[];
}

const reference = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../packages/reference-data/${path}`, import.meta.url), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(reference("equipment-types.json")).equipment_types);
const kitchen = resolveEquipment(EquipmentSnapshot.parse(reference("kitchens/typical-us-apartment.json")), registry);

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

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

describe("starting a cook", () => {
  test("stores the Version, the deadline, the default kitchen, and schedule()'s timeline", async () => {
    const { database, mine, start, cookOf, pieId } = await setup();
    const loaded = await loadRecipe(database.db, mine.id, pieId);
    if (loaded === undefined) throw new Error("no recipe");
    const expansion = expand(loaded.library, loaded.root, {});
    const expected = schedule(expansion, loaded.library, {
      mode: "jit",
      equipment: { kitchen, registry },
      lexicon: loadLexicon(),
      stations: stationDataOf(reference("stations.json")),
    });

    const id = await start();
    const cook = await cookOf(id);
    expect(cook).toMatchObject({
      id,
      ref: "apple-pie",
      version: pieId,
      title: versionOf(PIE).version.implementation.name,
      params: {},
      choose: {},
      serveBy: SERVE_BY,
      mode: "jit",
      kitchen: "typical-us-apartment",
      events: [],
    });
    expect(cook.timeline.mode).toBe("jit");
    expect(cook.timeline.tasks).toEqual(expected.tasks);
    expect(cook.timeline.tasks.length).toBeGreaterThan(0);
    expect(cook.timeline.goals).toEqual(expected.goals);
    for (const issue of expected.issues) expect(cook.timeline.issues).toContain(issue);
  });

  test("schedules at the params, the choice, and the mode asked for", async () => {
    const { database, mine, start, cookOf, pieId } = await setup();
    const loaded = await loadRecipe(database.db, mine.id, pieId);
    if (loaded === undefined) throw new Error("no recipe");
    const asked = { params: { pies: "2 {pie}" }, choose: { syrup: "sorghum" } };
    const expansion = expand(loaded.library, loaded.root, asked);
    const expected = schedule(expansion, loaded.library, {
      mode: "relaxed",
      equipment: { kitchen, registry },
      lexicon: loadLexicon(),
      stations: stationDataOf(reference("stations.json")),
    });

    const cook = await cookOf(await start({ ...asked, mode: "relaxed" }));
    expect(cook).toMatchObject({ ...asked, mode: "relaxed" });
    expect(cook.timeline.tasks).toEqual(expected.tasks);
  });

  test("keeps its Version after the recipe moves on", async () => {
    const { database, mine, start, cookOf, pieId } = await setup();
    const id = await start();
    const pie = versionOf(PIE).version;
    const next = Version.parse({
      ...pie,
      implementation: { ...pie.implementation, name: "A newer pie" },
      parents: [pieId],
    });
    const nextId = versionId(next);
    await putVersion(database.db, mine.id, nextId, next);
    await moveRef(database.db, mine.id, { name: "apple-pie", expected: pieId, target: nextId });
    const cook = await cookOf(id);
    expect(cook.version).toBe(pieId);
    expect(cook.title).toBe(pie.implementation.name);
  });

  test("an L0 recipe can be cooked: no timeline, and its steps take events", async () => {
    const { store, call, start, cookOf } = await setup();
    await store("toast", toast);
    const id = await start({ ref: "toast" });
    const cook = await cookOf(id);
    expect(cook.timeline.tasks).toEqual([]);
    expect(cook.timeline.issues).toContain(
      "toast-l0: L0 raw imports cannot be expanded or scaled; parse ingredients to reach L1 first",
    );
    expect((await call(`/api/v1/cooks/${id}/events`, { type: "step-start", node: "step-1" })).status).toBe(201);
  });

  test.each([
    ["serveBy", { serveBy: "tomorrow" }],
    ["params", { params: { nope: "1" } }],
    ["params", { params: { pies: "banana" } }],
    ["mode", { mode: "fast" }],
  ])("refuses a bad %s: %o", async (field, over) => {
    const { call } = await setup();
    const res = await call("/api/v1/cooks", { ref: "apple-pie", serveBy: SERVE_BY, ...over });
    const body = await problemOf(res, 422, "validation-failed");
    expect(body).toMatchObject({ errors: [{ pointer: `/body/${field}` }] });
  });
});

describe("cook events", () => {
  test("records step, timer, note, and deviation events in time order", async () => {
    const { call, start, cookOf } = await setup();
    const id = await start();
    const node = (await cookOf(id)).timeline.tasks[0]?.node;
    const events = [
      { type: "step-done", node, at: "2026-12-25T15:10:00.000Z" },
      { type: "step-start", node, at: "2026-12-25T15:00:00.000Z" },
      { type: "timer-start", node, at: "2026-12-25T15:01:00.000Z" },
      { type: "timer-stop", node, at: "2026-12-25T15:02:00.000Z" },
      { type: "note", text: "Oven runs hot", at: "2026-12-25T15:03:00.000Z" },
      { type: "deviation", node, text: "used 2 onions", at: "2026-12-25T15:04:00.000Z" },
    ];
    for (const event of events) {
      const res = await call(`/api/v1/cooks/${id}/events`, event);
      expect(res.status).toBe(201);
      expect(await res.json()).toHaveProperty("id");
    }
    const stored = (await cookOf(id)).events;
    expect(stored.map((e) => e.type)).toEqual([
      "step-start",
      "timer-start",
      "timer-stop",
      "note",
      "deviation",
      "step-done",
    ]);
    expect(stored[0]).toMatchObject({ node, text: null, at: "2026-12-25T15:00:00.000Z" });
    expect(stored[3]).toMatchObject({ node: null, text: "Oven runs hot" });
  });

  test("stamps an event that gives no time", async () => {
    const { call, start, cookOf } = await setup();
    const id = await start();
    const before = Date.now() - 60_000;
    expect((await call(`/api/v1/cooks/${id}/events`, { type: "note", text: "hi" })).status).toBe(201);
    const at = (await cookOf(id)).events[0]?.at ?? "";
    expect(Date.parse(at)).toBeGreaterThan(before);
  });

  test.each([
    ["node", { type: "step-start" }],
    ["node", { type: "timer-start", node: "no-such-step" }],
    ["text", { type: "note" }],
    ["text", { type: "deviation", text: "" }],
    ["type", { type: "photo" }],
    ["at", { type: "note", text: "x", at: "noon" }],
  ])("refuses a bad %s: %o", async (field, event) => {
    const { call, start } = await setup();
    const id = await start();
    const body = await problemOf(await call(`/api/v1/cooks/${id}/events`, event), 422, "validation-failed");
    expect(body).toMatchObject({ errors: [{ pointer: `/body/${field}` }] });
  });
});

describe("cooks are private to the household", () => {
  test("another household, an unknown ref, and an unknown cook are not found", async () => {
    const { call, start, theirs } = await setup();
    const id = await start();
    const note = { type: "note", text: "x" };
    await problemOf(await call(`/api/v1/cooks/${id}`, undefined, theirs.session), 404, "not-found");
    await problemOf(await call(`/api/v1/cooks/${id}/events`, note, theirs.session), 404, "not-found");
    await problemOf(await call("/api/v1/cooks", { ref: "nope", serveBy: SERVE_BY }), 404, "not-found");
    await problemOf(await call("/api/v1/cooks/not-a-uuid"), 404, "not-found");
    await problemOf(await call("/api/v1/cooks/00000000-0000-4000-8000-000000000000/events", note), 404, "not-found");
  });

  test("needs a session", async () => {
    const { call } = await setup();
    await problemOf(await call("/api/v1/cooks", { ref: "apple-pie", serveBy: SERVE_BY }, ""), 401, "unauthorized");
  });

  test("the OpenAPI document names the three operations", async () => {
    const { app } = await setup();
    const doc = openApiDocument(app);
    expect(doc.paths?.["/api/v1/cooks"]?.post?.operationId).toBe("createCook");
    expect(doc.paths?.["/api/v1/cooks/{id}"]?.get?.operationId).toBe("getCook");
    expect(doc.paths?.["/api/v1/cooks/{id}/events"]?.post?.operationId).toBe("addCookEvent");
  });
});

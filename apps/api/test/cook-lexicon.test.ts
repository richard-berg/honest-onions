// Target: apps/api/test/cook-lexicon.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  resolveEquipment,
  wrapLibrary,
} from "@honestonions/engines/core";
import { replan, schedule, stationDataOf } from "@honestonions/engines/schedule";
import { Bundle, EquipmentSnapshot, EquipmentTypes, type Version, versionId } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { openApiDocument } from "../src/openapi.ts";
import { loadRecipe } from "../src/recipes.ts";

const ORIGIN = "http://localhost";
const SERVE_BY = "2026-12-25T18:00:00.000Z";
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

const reference = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../packages/reference-data/${path}`, import.meta.url), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(reference("equipment-types.json")).equipment_types);
const kitchen = resolveEquipment(EquipmentSnapshot.parse(reference("kitchens/typical-us-apartment.json")), registry);
const lexicon = loadLexicon();
const stations = stationDataOf(reference("stations.json"));
const opts = { mode: "jit" as const, equipment: { kitchen, registry }, lexicon, stations };

interface TaskBody {
  node: string;
  start: number;
  end: number;
  load: number;
  polls?: number[];
}
interface CookBody {
  timeline: { lexicon?: string; tasks: TaskBody[]; issues: string[] };
}

/** An ISO date-time `seconds` from the planned serve time. */
const at = (seconds: number) => new Date(Date.parse(SERVE_BY) + seconds * 1000).toISOString();

/** A fresh database where one household holds the apple pie, its dough, and their Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const household = await createHousehold(database.db, "mine");
  const invite = await createInvite(database.db, {
    expiresAt: new Date(Date.now() + 3_600_000),
    householdId: household,
    role: "owner",
  });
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
  await withNamespace(database.db, household, async (tx) => {
    for (const product of pies.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: household, id: product.id, body: product });
  });
  await store("pie-dough", versionOf(DOUGH).version);
  const pieId = await store("apple-pie", versionOf(PIE).version);
  const call = (path: string, body?: unknown) =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const start = async () => {
    const res = await call("/api/v1/cooks", { ref: "apple-pie", serveBy: SERVE_BY });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const get = async <T>(path: string) => {
    const res = await call(path);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  const planned = async () => {
    const loaded = await loadRecipe(database.db, household, pieId);
    if (loaded === undefined) throw new Error("no recipe");
    const expansion = expand(loaded.library, loaded.root, {});
    return { expansion, library: loaded.library, timeline: schedule(expansion, loaded.library, opts) };
  };
  return { app, database, household, start, get, planned };
}

describe("a Cook is scheduled with the Technique lexicon", () => {
  test("stores the polls of intermittent steps and the lexicon's content id", async () => {
    const { start, get, planned } = await setup();
    const { timeline } = await planned();
    expect(timeline.tasks.some((task) => (task.polls?.length ?? 0) > 0)).toBe(true);

    const cook = await get<CookBody>(`/api/v1/cooks/${await start()}`);
    expect(cook.timeline.lexicon).toBe(lexicon.contentId);
    expect(cook.timeline.tasks).toEqual(timeline.tasks);
    expect(cook.timeline.issues.filter((issue) => issue.includes("without a Technique lexicon"))).toEqual([]);
  });

  test("replans with the lexicon, and each check moves with its step", async () => {
    const { start, get, planned } = await setup();
    const { expansion, library, timeline } = await planned();
    const id = await start();
    // Nothing has happened and it is already late, so every step moves.
    const now = -600;
    const expected = replan(expansion, library, timeline, { now, done: [], running: [] }, opts);
    expect(expected.tasks.some((task) => (task.polls?.length ?? 0) > 0)).toBe(true);

    const next = await get<{ tasks: TaskBody[] }>(`/api/v1/cooks/${id}/replan?at=${at(now)}`);
    expect(next.tasks).toEqual(expected.tasks);
  });

  test("the OpenAPI document has a task's polls and a timeline's lexicon", async () => {
    const { app } = await setup();
    const schemas = openApiDocument(app).components?.schemas;
    expect(schemas?.["CookTask"]).toMatchObject({ properties: { polls: { type: "array" } } });
    expect(schemas?.["CookTimeline"]).toMatchObject({ properties: { lexicon: { type: "string" } } });
  });

  test("a Cook stored before the lexicon still reads", async () => {
    const { database, household, start, get } = await setup();
    const id = await start();
    await withNamespace(database.db, household, (tx) =>
      tx
        .update(schema.cooks)
        .set({ timeline: { mode: "jit", tasks: [], goals: { F: 0, S: 0, O: 0 }, issues: [] } })
        .where(eq(schema.cooks.id, id)),
    );
    const cook = await get<CookBody>(`/api/v1/cooks/${id}`);
    expect(cook.timeline.lexicon).toBeUndefined();
    expect(cook.timeline.tasks).toEqual([]);
  });
});

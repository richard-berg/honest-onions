// Target: apps/api/test/cook-stored.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import {
  buildEquipmentRegistry,
  buildLibrary,
  expand,
  resolveEquipment,
  wrapLibrary,
} from "@honestonions/engines/core";
import { type Progress, replan, schedule, stationDataOf } from "@honestonions/engines/schedule";
import { Bundle, EquipmentSnapshot, EquipmentTypes, versionId } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { loadRecipe } from "../src/recipes.ts";

const ORIGIN = "http://localhost";
const SERVE_BY = "2026-12-25T18:00:00.000Z";
const HOUR = 3600;

const fixture = (name: string) =>
  Bundle.parse(JSON.parse(readFileSync(new URL(`../../../fixtures/recipes/${name}.json`, import.meta.url), "utf8")));
const reference = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../packages/reference-data/${path}`, import.meta.url), "utf8"));
const registry = buildEquipmentRegistry(EquipmentTypes.parse(reference("equipment-types.json")).equipment_types);
const kitchen = resolveEquipment(EquipmentSnapshot.parse(reference("kitchens/typical-us-apartment.json")), registry);
const stations = stationDataOf(reference("stations.json"));
const opts = { mode: "jit" as const, equipment: { kitchen, registry }, lexicon: loadLexicon(), stations };

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

interface Task {
  node: string;
  stored?: string;
  defaulted?: true;
}

/** A household that holds a fixture file's recipes, with a Cook of `recipe` started for `SERVE_BY`. */
async function setup(file: string, recipe: string) {
  const bundle = fixture(file);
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
  await withNamespace(database.db, household, async (tx) => {
    for (const product of bundle.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: household, id: product.id, body: product });
  });
  let target: string | undefined;
  for (const [name, { version }] of wrapLibrary(buildLibrary([bundle])).versions) {
    const id = versionId(version);
    expect(await putVersion(database.db, household, id, version)).toEqual({ ok: true, id });
    expect(await moveRef(database.db, household, { name, expected: null, target: id })).toMatchObject({ ok: true });
    if (name === recipe) target = id;
  }
  if (target === undefined) throw new Error(`no Version of ${recipe}`);
  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
  const created = await app.request("/api/v1/cooks", {
    method: "POST",
    headers,
    body: JSON.stringify({ ref: recipe, serveBy: SERVE_BY }),
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const get = async (path: string): Promise<unknown> => {
    const res = await app.request(path, { headers });
    expect(res.status).toBe(200);
    return await res.json();
  };
  /** The same Cook as the engines see it: its planned timeline, and the replan of it. */
  const loaded = await loadRecipe(database.db, household, target);
  if (loaded === undefined) throw new Error("no recipe");
  const expansion = expand(loaded.library, loaded.root, {});
  const planned = schedule(expansion, loaded.library, opts);
  const expected = (progress: Progress) => replan(expansion, loaded.library, planned, progress, opts);
  return { id, get, planned, expected };
}

describe("a stored Cook's timeline", () => {
  test("keeps the condition a step's output is stored in", async () => {
    const { id, get, planned } = await setup("plated", "rum-spheres-alinea");
    expect(planned.tasks.some((task) => task.stored === "fridge")).toBe(true);
    const out = (await get(`/api/v1/cooks/${id}`)) as { timeline: { tasks: Task[] } };
    expect(out.timeline.tasks).toEqual(planned.tasks);
  });

  test("keeps that a step's time and attention are defaults", async () => {
    const { id, get, planned } = await setup("baking", "devils-food-cake-bravetart");
    expect(planned.tasks.some((task) => task.defaulted)).toBe(true);
    const out = (await get(`/api/v1/cooks/${id}`)) as { timeline: { tasks: Task[] } };
    expect(out.timeline.tasks).toEqual(planned.tasks);
  });

  test("replans a recipe with a stored output as the engines replan their own timeline", async () => {
    const { id, get, planned, expected } = await setup("plated", "rum-spheres-alinea");
    const first = planned.tasks[0];
    if (first === undefined) throw new Error("no tasks");
    const now = first.start - 24 * HOUR;
    const at = new Date(Date.parse(SERVE_BY) + now * 1000).toISOString();
    const out = (await get(`/api/v1/cooks/${id}/replan?at=${encodeURIComponent(at)}`)) as {
      tasks: Task[];
      issues: string[];
    };
    const want = expected({ now, done: [], running: [] });
    expect(out.tasks).toEqual(want.tasks);
    expect(out.issues).toEqual(want.issues);
  });
});

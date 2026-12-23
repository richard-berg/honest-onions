// Target: apps/api/test/cook-replan.test.ts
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
import { Bundle, EquipmentSnapshot, EquipmentTypes, type Version, versionId } from "@honestonions/recipe-schema";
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
const stations = stationDataOf(reference("stations.json"));
const opts = { mode: "jit" as const, equipment: { kitchen, registry }, lexicon: loadLexicon(), stations };

interface Replan {
  serveBy: string;
  tasks: { node: string; start: number; end: number }[];
  moved: { node: string; start: number; end: number; wasStart: number; wasEnd: number }[];
  issues: string[];
}

/** An ISO date-time `seconds` from the planned serve time. */
const at = (seconds: number) => new Date(Date.parse(SERVE_BY) + seconds * 1000).toISOString();

/** A fresh database where one household holds the apple pie, its dough, and their Products. */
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
  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string };
  };
  const { id } = await post("/api/v1/cooks", { ref: "apple-pie", serveBy: SERVE_BY });
  const event = (type: string, node: string, seconds: number) =>
    post(`/api/v1/cooks/${id}/events`, { type, node, at: at(seconds) });
  const request = (path: string) => app.request(path, { headers });
  const replanAt = async (seconds: number) => {
    const res = await request(`/api/v1/cooks/${id}/replan?at=${encodeURIComponent(at(seconds))}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Replan;
  };
  /** The same Cook as the engines see it: its planned timeline, and the replan of it. */
  const loaded = await loadRecipe(database.db, household, pieId);
  if (loaded === undefined) throw new Error("no recipe");
  const expansion = expand(loaded.library, loaded.root, {});
  const planned = schedule(expansion, loaded.library, opts);
  const first = planned.tasks[0];
  if (first === undefined) throw new Error("no tasks");
  const expected = (progress: Progress) => replan(expansion, loaded.library, planned, progress, opts);
  return { id, event, request, replanAt, planned, first, expected };
}

const HOUR = 3600;

describe("replanning a cook", () => {
  test("before anything starts, nothing moves and the serve time stands", async () => {
    const { replanAt, planned, first } = await setup();
    const out = await replanAt(first.start - 24 * HOUR);
    expect(out.moved).toEqual([]);
    expect(out.serveBy).toBe(SERVE_BY);
    expect(out.tasks).toEqual(planned.tasks);
  });

  test("a running step that overruns moves the steps after it and the serve time", async () => {
    const { event, replanAt, planned, first, expected } = await setup();
    await event("step-start", first.node, first.start);
    const now = first.end + 2 * HOUR;
    const out = await replanAt(now);
    const want = expected({ now, done: [], running: [{ node: first.node, start: first.start }] });
    expect(out.tasks).toEqual(want.tasks);
    expect(out.issues).toEqual(want.issues);
    const late = Math.max(0, ...want.tasks.map((task) => task.end));
    expect(late).toBeGreaterThan(0);
    expect(out.serveBy).toBe(at(late));
    expect(out.moved.length).toBeGreaterThan(0);
    for (const move of out.moved) {
      const was = planned.tasks.find((task) => task.node === move.node);
      const is = want.tasks.find((task) => task.node === move.node);
      expect(move).toEqual({ node: move.node, start: is?.start, end: is?.end, wasStart: was?.start, wasEnd: was?.end });
      expect([move.start, move.end]).not.toEqual([move.wasStart, move.wasEnd]);
    }
  });

  test("a running timer counts as a started step", async () => {
    const { event, replanAt, first, expected } = await setup();
    await event("timer-start", first.node, first.start);
    const now = first.end + 2 * HOUR;
    const out = await replanAt(now);
    expect(out.tasks).toEqual(expected({ now, done: [], running: [{ node: first.node, start: first.start }] }).tasks);
  });

  test("a step finished late keeps when it really ran", async () => {
    const { event, replanAt, first, expected } = await setup();
    await event("step-start", first.node, first.start);
    const end = first.end + HOUR;
    await event("step-done", first.node, end);
    const out = await replanAt(end);
    const done = [{ node: first.node, start: first.start, end }];
    expect(out.tasks).toEqual(expected({ now: end, done, running: [] }).tasks);
    expect(out.moved.map((move) => move.node)).toContain(first.node);
  });

  test("a step marked done with no start took its planned length", async () => {
    const { event, replanAt, first, expected } = await setup();
    const end = first.end + HOUR;
    await event("step-done", first.node, end);
    const out = await replanAt(end);
    const done = [{ node: first.node, start: end - (first.end - first.start), end }];
    expect(out.tasks).toEqual(expected({ now: end, done, running: [] }).tasks);
  });

  test("refuses a time that isn't one, and a cook the household doesn't have", async () => {
    const { id, request } = await setup();
    const bad = await request(`/api/v1/cooks/${id}/replan?at=soon`);
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ errors: [{ pointer: "/query/at" }] });
    expect((await request("/api/v1/cooks/00000000-0000-4000-8000-000000000000/replan")).status).toBe(404);
    expect((await request("/api/v1/cooks/nope/replan")).status).toBe(404);
  });
});

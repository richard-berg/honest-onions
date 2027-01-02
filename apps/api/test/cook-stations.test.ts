// Target: apps/api/test/cook-stations.test.ts
// A Cook is scheduled and replanned with the station data: moves and hand-washes reach the cook.
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildEquipmentRegistry, expand, resolveEquipment } from "@honestonions/engines/core";
import { schedule, stationDataOf } from "@honestonions/engines/schedule";
import {
  localReferenceId,
  EquipmentSnapshot,
  EquipmentTypes,
  FORMAT,
  Version,
  versionId,
} from "@honestonions/recipe-schema";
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
const SERVE_BY = "2026-12-25T18:00:00.000Z";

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

interface Task {
  node: string;
  start: number;
  end: number;
  kind: string;
}
interface CookBody {
  timeline: { stations?: true; tasks: Task[] };
  steps: { node: string; text: string; ingredients: unknown[]; recipe: string | null }[];
}
interface ReplanBody {
  tasks: Task[];
  moved: unknown[];
}

const hands = { attention: "active", duration: "5 min" };
// An egg is chopped at the counter (raw food, so a hand-wash follows), then cooked at the stove.
const scramble = Version.parse({
  format: FORMAT,
  implementation: {
    id: "scramble",
    name: "Scramble",
    produces: [{ port: "out", product: localReferenceId("p", "water") }],
    params: {},
    equipment: {
      board: { type: localReferenceId("e", "cutting-board") },
      skillet: { type: localReferenceId("e", "skillet") },
    },
    nodes: [
      { id: "eggs", kind: "input", product: localReferenceId("p", "egg"), qty: "2 {egg}" },
      {
        id: "chop",
        kind: "op",
        technique: localReferenceId("t", "chop"),
        in: ["eggs"],
        uses: ["board"],
        text: "Chop.",
        time: hands,
      },
      {
        id: "cook",
        kind: "op",
        technique: localReferenceId("t", "saute"),
        in: ["chop"],
        uses: ["skillet"],
        text: "Cook.",
        time: hands,
      },
    ],
    outputs: { out: { from: "cook" } },
  },
  parents: [],
  lock: {},
});

/** A fresh database with one signed-in household that has started a Cook of the scramble. */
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
  const version = versionId(scramble);
  expect(await putVersion(database.db, household, version, scramble)).toEqual({ ok: true, id: version });
  expect(await moveRef(database.db, household, { name: "scramble", expected: null, target: version })).toMatchObject({
    ok: true,
  });
  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
  const started = await app.request("/api/v1/cooks", {
    method: "POST",
    headers,
    body: JSON.stringify({ ref: "scramble", serveBy: SERVE_BY }),
  });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as { id: string };

  const read = async () => {
    const res = await app.request(`/api/v1/cooks/${id}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as CookBody;
  };
  const replan = async () => {
    const at = new Date(Date.parse(SERVE_BY) - 24 * 3600 * 1000).toISOString();
    const res = await app.request(`/api/v1/cooks/${id}/replan?at=${encodeURIComponent(at)}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as ReplanBody;
  };
  /** Compute the expected timeline independently of the HTTP routes. */
  const planned = async () => {
    const loaded = await loadRecipe(database.db, household, version);
    if (loaded === undefined) throw new Error("no recipe");
    const expansion = expand(loaded.library, loaded.root, {});
    const timeline = schedule(expansion, loaded.library, {
      mode: "jit",
      equipment: { kitchen, registry },
      lexicon: loadLexicon(),
      stations: stationDataOf(reference("stations.json")),
    });
    return timeline;
  };
  return { app, read, replan, planned };
}

const inferredNodes = (tasks: readonly Task[]) =>
  tasks
    .filter((task) => task.kind !== "step")
    .map((task) => task.node)
    .sort();

describe("a cook's stations (#430)", () => {
  test("schedules the moves and hand-washes, and marks the stored timeline", async () => {
    const { read } = await setup();
    const cook = await read();
    expect(cook.timeline.stations).toBe(true);
    expect(inferredNodes(cook.timeline.tasks)).toEqual(["move@stove", "wash@sink"]);
  });

  test("words a move and a hand-wash", async () => {
    const { read } = await setup();
    const cook = await read();
    expect(cook.steps.find((step) => step.node === "move@stove")).toEqual({
      node: "move@stove",
      text: "Go to the stove.",
      ingredients: [],
      recipe: null,
    });
    expect(cook.steps.find((step) => step.node === "wash@sink")).toEqual({
      node: "wash@sink",
      text: "Wash your hands at the sink.",
      ingredients: [],
      recipe: null,
    });
  });

  test("replans with the same stations", async () => {
    const { read, replan } = await setup();
    const planned = await read();
    const next = await replan();
    expect(inferredNodes(next.tasks)).toEqual(["move@stove", "wash@sink"]);
    expect(next.tasks).toEqual(planned.timeline.tasks);
    expect(next.moved).toEqual([]);
  });

  test("a stored schedule round-trips its station tasks through a replan", async () => {
    const { replan, planned, read } = await setup();
    const expected = await planned();
    expect((await read()).timeline.stations).toBe(true);
    const next = await replan();
    expect(inferredNodes(next.tasks)).toEqual(["move@stove", "wash@sink"]);
    expect(next.tasks).toEqual(expected.tasks);
    expect(next.moved).toEqual([]);
  });

  test("the API describes the stations mark", async () => {
    const { app } = await setup();
    const schemas = openApiDocument(app).components?.schemas;
    expect(schemas?.["CookTimeline"]).toMatchObject({ properties: { stations: { type: "boolean" } } });
  });
});

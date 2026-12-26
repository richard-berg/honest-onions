import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, expand } from "@honestonions/engines/core";
import { type Progress, replan, schedule } from "@honestonions/engines/schedule";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { CookReplanSchema, CookSchema, CreatedCookSchema } from "../src/routes/cooks.ts";

const ORIGIN = "http://localhost";
const SERVE_BY = "2026-12-25T18:00:00.000Z";
const START = "2026-12-25T17:57:00.250Z";
const DONE = "2026-12-25T17:58:30.250Z";
const justBefore = (at: string) => new Date(Date.parse(at) - 1).toISOString();

// Starting early and finishing in less than two minutes makes all three states observable.
const tea = Version.parse({
  format: FORMAT,
  implementation: {
    id: "tea",
    name: "Tea",
    produces: [{ port: "out", product: "tea" }],
    params: {},
    nodes: [
      {
        id: "steep",
        kind: "op",
        technique: "steep",
        text: "Steep the tea.",
        time: { attention: "passive", duration: "2 min" },
      },
    ],
    outputs: { out: { from: "steep" } },
  },
  parents: [],
  lock: {},
});

const library = buildLibrary([{ format: FORMAT, implementations: [tea.implementation] }]);
const expansion = expand(library, "tea");
const planned = schedule(expansion, library);

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A fresh household with a Cook of the tea and no events yet. */
async function setup() {
  const { db } = await server.freshDatabase();
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const owner = async (name: string) => {
    const householdId = await createHousehold(db, name);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const invite = await createInvite(db, { expiresAt, householdId, role: "owner" });
    const signUp = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: "correct horse battery", invite }),
    });
    expect(signUp.status).toBe(200);
    const session = signUp.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { householdId, headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" } };
  };
  const { householdId, headers } = await owner("mine");
  const id = versionId(tea);
  expect(await putVersion(db, householdId, id, tea)).toEqual({ ok: true, id });
  expect(await moveRef(db, householdId, { name: "tea", expected: null, target: id })).toMatchObject({ ok: true });
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
    expect(res.status).toBe(201);
    return res.json();
  };
  const cook = CreatedCookSchema.parse(await post("/api/v1/cooks", { ref: "tea", serveBy: SERVE_BY }));
  const path = `/api/v1/cooks/${cook.id}`;
  const event = (type: string, at: string) => post(`${path}/events`, { type, node: "steep", at });
  const read = async () => CookSchema.parse(await (await app.request(path, { headers })).json());
  const replanAt = (at: string, by = headers) =>
    app.request(`${path}/replan?at=${encodeURIComponent(at)}`, { headers: by });
  return { owner, event, read, replanAt };
}

test.each(["step-start", "timer-start"])("replans through the requested instant for a %s", async (type) => {
  const { event, read, replanAt } = await setup();
  await event(type, START);
  await event("step-done", DONE);
  const before = await read();
  expect(before.timeline.tasks).toEqual(planned.tasks);

  const check = async (at: string, progress: Progress) => {
    const res = await replanAt(at);
    expect(res.status).toBe(200);
    const out = CookReplanSchema.parse(await res.json());
    const expected = replan(expansion, library, planned, progress);
    expect.soft(out.tasks, at).toEqual(expected.tasks);
    expect.soft(out.issues, at).toEqual(expected.issues);
    expect(out.serveBy).toBe(SERVE_BY);
  };
  // Each event and the millisecond before it round to the same timeline second.
  const running = [{ node: "steep", start: -180 }];
  const done = [{ node: "steep", start: -180, end: -90 }];
  await check(justBefore(START), { now: -180, running: [], done: [] });
  await check(START, { now: -180, running, done: [] });
  await check(justBefore(DONE), { now: -90, running, done: [] });
  await check(DONE, { now: -90, running: [], done });

  const after = await read();
  expect(after.timeline).toEqual(before.timeline);
  expect(after.events).toEqual(before.events);
});

test("a year-zero cutoff leaves the planned tasks unchanged before any events", async () => {
  const { replanAt } = await setup();
  const res = await replanAt("0000-01-01T00:00:00.000Z");
  expect(res.status).toBe(200);
  const out = CookReplanSchema.parse(await res.json());
  expect(out.tasks).toEqual(planned.tasks);
  expect(out.moved).toEqual([]);
  expect(out.serveBy).toBe(SERVE_BY);
});

test("another household cannot replan the Cook at a past time", async () => {
  const { owner, event, replanAt } = await setup();
  await event("step-start", START);
  const other = await owner("other");
  expect((await replanAt(START, other.headers)).status).toBe(404);
});

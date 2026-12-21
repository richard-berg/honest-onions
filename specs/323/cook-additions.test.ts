// Target: apps/api/test/cook-additions.test.ts
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { DRAFT_FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";
const SERVE_BY = "2026-12-25T18:00:00.000Z";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

interface Addition {
  from: string;
  at: number;
  cost: number;
}
interface Task {
  node: string;
  start: number;
  end: number;
  additions?: Addition[];
}
interface Cook {
  timeline: { tasks: Task[] };
  steps: { node: string; additions?: { from: string; name: string; amount: string | null }[] }[];
}

const op = (id: string, duration: string, attention: string, extra: object = {}) => ({
  id,
  kind: "op",
  technique: "simmer",
  text: id,
  time: { attention, duration },
  ...extra,
});

/** A soup whose pot takes stock every 5 minutes, chopped parsley at 8 minutes, and lemon juice twice. */
const soup = Version.parse({
  format: DRAFT_FORMAT,
  implementation: {
    id: "soup",
    name: "Soup",
    produces: [{ port: "out", product: "soup" }],
    params: {},
    nodes: [
      { id: "stock", kind: "input", product: "chicken-stock", qty: "3 [cup_us]" },
      { id: "parsley", kind: "input", product: "parsley", qty: "2 [tbs_us]" },
      { id: "lemon", kind: "input", product: "lemon-juice", qty: "2 [tbs_us]" },
      op("chop", "2 min", "active", { in: ["parsley"] }),
      op("boil", "10 min", "passive"),
      op("simmer", "20 min", "passive", {
        in: [
          "boil",
          { from: "stock", interject: { every: "5 min" } },
          { from: "chop", interject: { at: "8 min" } },
          { from: "lemon", qty: "1 [tbs_us]", interject: { at: "10 min" } },
          { from: "lemon", qty: "remainder", interject: { before: "end", for: "1 min" } },
        ],
      }),
    ],
    outputs: { out: { from: "simmer", storage: [{ max: "1 h" }] } },
  },
  parents: [],
  lock: {},
});

/** A fresh database where one household holds the soup, and a Cook of it started and read back. */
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
  const id = versionId(soup);
  expect(await putVersion(database.db, household, id, soup)).toEqual({ ok: true, id });
  expect(await moveRef(database.db, household, { name: "soup", expected: null, target: id })).toMatchObject({
    ok: true,
  });
  const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
  const started = await app.request("/api/v1/cooks", {
    method: "POST",
    headers,
    body: JSON.stringify({ ref: "soup", serveBy: SERVE_BY }),
  });
  expect(started.status).toBe(201);
  const { id: cookId } = (await started.json()) as { id: string };
  const get = async <T>(path: string) => {
    const res = await app.request(`/api/v1/cooks/${cookId}${path}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  return { cook: await get<Cook>(""), replan: () => get<{ tasks: Task[] }>("/replan?at=2026-12-25T10:00:00.000Z") };
}

const taskAt = (tasks: Task[], node: string) => {
  const found = tasks.find((task) => task.node === node);
  if (found === undefined) throw new Error(`no task ${node}`);
  return found;
};

/** Each addition as its source and its seconds after the step starts. */
const offsets = (task: Task) => (task.additions ?? []).map((a) => [a.from, a.at - task.start]);

const EXPECTED = [
  ["stock", 300],
  ["chop", 480],
  ["lemon", 600],
  ["stock", 600],
  ["stock", 900],
  ["lemon", 1140],
  ["stock", 1185],
];

describe("a cook's timed additions", () => {
  test("the stored timeline's task lists when each addition is due", async () => {
    const { cook } = await setup();
    const simmer = taskAt(cook.timeline.tasks, "simmer");
    expect(offsets(simmer)).toEqual(EXPECTED);
    expect(simmer.additions?.[0]?.cost).toBe(15);
  });

  test("a replan's tasks list them too", async () => {
    const { replan } = await setup();
    const { tasks } = await replan();
    expect(offsets(taskAt(tasks, "simmer"))).toEqual(EXPECTED);
  });

  test("the step names each source as its text would, with its amount when one edge gives it", async () => {
    const { cook } = await setup();
    const simmer = cook.steps.find((step) => step.node === "simmer");
    expect(simmer?.additions).toEqual([
      { from: "stock", name: "chicken stock", amount: "3 cups" },
      { from: "chop", name: "the chop", amount: null },
      { from: "lemon", name: "lemon juice", amount: null },
    ]);
  });

  test("a step that nothing is added to has no additions", async () => {
    const { cook } = await setup();
    for (const step of cook.steps.filter((found) => found.node !== "simmer"))
      expect(step).not.toHaveProperty("additions");
    expect(taskAt(cook.timeline.tasks, "boil")).not.toHaveProperty("additions");
  });
});

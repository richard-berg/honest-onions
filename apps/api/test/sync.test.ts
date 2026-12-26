import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { closureOf, SYNC_BATCH } from "../src/sync.ts";

const ORIGIN = "http://localhost";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A Version, distinct by `message`, and its content id. */
function version(message: string, parents: string[] = [], lock: Record<string, string> = {}) {
  const body = Version.parse({
    format: FORMAT,
    implementation: {
      id: "t",
      params: {},
      produces: [{ port: "out", product: "p" }],
      nodes: [{ id: "water", kind: "input", product: "water", qty: "1 g" }],
      outputs: { out: { from: "water" } },
    },
    parents,
    lock,
    meta: { message },
  });
  return { id: versionId(body), body };
}

const Fetched = z.object({
  refs: z.array(z.object({ name: z.string(), target: z.string(), seq: z.number() })),
  objects: z.array(z.object({ id: z.string(), body: z.unknown() })),
  more: z.boolean(),
});

/** A fresh database with two signed-in household owners. */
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
    return res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
  };
  const mine = await owner("mine");
  const theirs = await owner("theirs");
  const post = (path: "fetch" | "push", body: unknown, session = mine) =>
    app.request(`/api/v1/sync/${path}`, {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const push = async (objects: unknown[], refs: unknown[] = [], session = mine) => {
    const res = await post("push", { objects, refs }, session);
    expect(res.status).toBe(200);
    return res.json();
  };
  const fetched = async (body: { want?: string[]; have: string[] }, session = mine) => {
    const res = await post("fetch", body, session);
    expect(res.status).toBe(200);
    return Fetched.parse(await res.json());
  };
  return { app, mine, theirs, post, push, fetched };
}

const ids = (fetched: z.infer<typeof Fetched>) => fetched.objects.map((object) => object.id);

test("closureOf lists dependencies first, once each, and stops at what's skipped or unknown", () => {
  const graph = new Map([
    ["a", []],
    ["b", ["a"]],
    ["c", ["a", "gone"]],
    ["d", ["b", "c"]],
  ]);
  expect(closureOf(graph, ["d", "d"])).toEqual(["a", "b", "c", "d"]);
  expect(closureOf(graph, ["d"], new Set(["b"]))).toEqual(["a", "c", "d"]);
  expect(closureOf(graph, ["gone"])).toEqual([]);
});

describe("sync push", () => {
  test("stores objects in any order and creates, moves, and refuses refs", async () => {
    const { push, fetched } = await setup();
    const one = version("one");
    const two = version("two", [one.id]);
    expect(await push([two, one], [{ name: "soup", expected: null, target: one.id }])).toEqual({
      refs: [{ name: "soup", status: "moved", seq: 1 }],
    });
    expect(
      await push(
        [],
        [
          { name: "soup", expected: two.id, target: two.id },
          { name: "stew", expected: null, target: `sha-256:${"a".repeat(64)}` },
          { name: "soup", expected: one.id, target: two.id },
        ],
      ),
    ).toEqual({
      refs: [
        { name: "soup", status: "conflict", current: one.id },
        { name: "stew", status: "missing-object" },
        { name: "soup", status: "moved", seq: 2 },
      ],
    });
    expect((await fetched({ have: [] })).refs).toEqual([{ name: "soup", target: two.id, seq: 2 }]);
  });

  test("a wrong id, a body that isn't a Version, or a missing dependency stores nothing", async () => {
    const { post, fetched } = await setup();
    const one = version("one");
    const orphan = version("orphan", [version("never sent").id]);
    const locked = version("locked", [], { use: version("never sent").id });
    for (const [bad, pointer] of [
      [{ id: `sha-256:${"a".repeat(64)}`, body: version("two").body }, "/body/objects/1/id"],
      [{ id: one.id, body: { format: "nope" } }, "/body/objects/1/body/format"],
      [orphan, "/body/objects/1/body"],
      [locked, "/body/objects/1/body"],
    ] as const) {
      const res = await post("push", {
        objects: [one, bad],
        refs: [{ name: "soup", expected: null, target: one.id }],
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({
        errors: expect.arrayContaining([{ pointer, code: expect.any(String) }]),
      });
    }
    expect(await fetched({ want: [one.id], have: [] })).toEqual({ refs: [], objects: [], more: false });
  });

  test("a dependency the household already holds is enough", async () => {
    const { push, fetched } = await setup();
    const one = version("one");
    const two = version("two", [one.id]);
    await push([one]);
    await push([two]);
    expect(ids(await fetched({ want: [two.id], have: [] }))).toEqual([one.id, two.id]);
  });

  test("needs a session and a known shape", async () => {
    const { post } = await setup();
    expect((await post("push", { objects: [], refs: [] }, "")).status).toBe(401);
    expect((await post("fetch", { have: [] }, "")).status).toBe(401);
    expect((await post("push", { objects: [] })).status).toBe(422);
    expect((await post("fetch", { have: ["nope"] })).status).toBe(422);
    const many = Array.from({ length: SYNC_BATCH + 1 }, (_, i) => version(String(i)));
    expect((await post("push", { objects: many, refs: [] })).status).toBe(422);
  });
});

describe("sync fetch", () => {
  test("returns only what `have` doesn't reach, through parents and the Lock, with verifiable bodies", async () => {
    const { push, fetched } = await setup();
    const child = version("child");
    const one = version("one");
    const two = version("two", [one.id], { use: child.id });
    await push([child, one, two], [{ name: "soup", expected: null, target: two.id }]);

    const all = await fetched({ have: [] });
    expect(ids(all)).toEqual([one.id, child.id, two.id]);
    for (const object of all.objects) expect(versionId(Version.parse(object.body))).toBe(object.id);
    expect(ids(await fetched({ have: [one.id] }))).toEqual([child.id, two.id]);
    expect(ids(await fetched({ have: [two.id] }))).toEqual([]);
    expect(ids(await fetched({ want: [child.id], have: [`sha-256:${"a".repeat(64)}`] }))).toEqual([child.id]);
  });

  test("a long history arrives in batches, each closed under its dependencies", async () => {
    const { push, fetched } = await setup();
    const chain = [version("0")];
    for (let i = 1; i <= SYNC_BATCH; i++) chain.push(version(String(i), [chain[i - 1]?.id ?? ""]));
    await push(chain.slice(0, SYNC_BATCH));
    await push(chain.slice(SYNC_BATCH), [{ name: "soup", expected: null, target: chain.at(-1)?.id }]);

    const first = await fetched({ have: [] });
    expect(first.more).toBe(true);
    expect(ids(first)).toEqual(chain.slice(0, SYNC_BATCH).map((object) => object.id));
    const second = await fetched({ have: ids(first) });
    expect(second).toMatchObject({ more: false });
    expect(ids(second)).toEqual([chain.at(-1)?.id]);
  });

  test("another household sees none of it", async () => {
    const { push, fetched, theirs } = await setup();
    const one = version("one");
    await push([one], [{ name: "soup", expected: null, target: one.id }]);
    expect(await fetched({ want: [one.id], have: [] }, theirs)).toEqual({ refs: [], objects: [], more: false });
  });
});

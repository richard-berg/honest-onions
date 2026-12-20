// Target: apps/api/test/conversion-routes.test.ts
import type { Complete } from "@honestonions/conversion";
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { EXAMPLE_BUNDLE } from "../../../packages/conversion/src/example.ts";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { conversionTasks } from "../src/conversion.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";
import { openApiDocument } from "../src/openapi.ts";

const ORIGIN = "http://localhost";
const PROBLEMS = "https://honestonions.org/problems/";
const GOOD = JSON.stringify(EXAMPLE_BUNDLE);

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A synthetic Paprika recipe, matching the pipeline's own example: three ingredients and two steps. */
const toast = {
  uid: "u1",
  name: "Garlic Toast",
  ingredients: "2 slices bread\n1 tablespoon butter, softened\n1 clove garlic, minced",
  directions: "Heat the oven to 400 F.\nMix the butter and garlic, spread on the bread, and bake until golden.",
  notes: "Invented note: good with soup.",
};

/** Answers "{}" to the first stage, then the pipeline's example bundle. */
const complete = (): Complete => {
  let calls = 0;
  return () => Promise.resolve({ text: calls++ === 0 ? "{}" : GOOD, costUsd: 0 });
};

/** A household holding the toast as an L0 recipe, and another household that holds nothing. */
async function setup(options: { conversionModel?: string } = { conversionModel: "fake:small" }) {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db, ...options });
  const owner = async (name: string) => {
    const id = await createHousehold(db, name);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const invite = await createInvite(db, { expiresAt, householdId: id, role: "owner" });
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: "correct horse battery", invite }),
    });
    const session = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { id, session };
  };
  const mine = await owner("mine");
  const theirs = await owner("theirs");
  const form = new FormData();
  const entry = gzipSync(strToU8(JSON.stringify(toast)));
  form.set("file", new File([new Uint8Array(zipSync({ "000.paprikarecipe": entry }))], "export.paprikarecipes"));
  await app.request("/api/v1/imports", {
    method: "POST",
    headers: { Cookie: mine.session, Origin: ORIGIN },
    body: form,
  });
  await runDueJobs(database.migratorUrl, importTasks(db));

  const post = (body: string, session = mine.session, type = "application/json") =>
    app.request("/api/v1/conversions", {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": type },
      body,
    });
  const convert = (ref: string, session = mine.session) => post(JSON.stringify({ ref }), session);
  const get = (id: string, session = mine.session) =>
    app.request(`/api/v1/conversions/${id}`, { headers: { Cookie: session } });
  const work = () => runDueJobs(database.migratorUrl, conversionTasks(db, { complete }));
  const rows = () => withNamespace(db, mine.id, (tx) => tx.select().from(schema.conversions));
  return { app, mine, theirs, post, convert, get, work, rows };
}

const problem = async (res: Response) => ({ status: res.status, type: ((await res.json()) as { type: string }).type });
const notFound = { status: 404, type: `${PROBLEMS}not-found` };
const conflict = { status: 409, type: `${PROBLEMS}conflict` };

describe("the conversion routes", () => {
  test("queue a conversion on the configured model, and report it queued and then done", async () => {
    const { convert, get, work } = await setup();
    const res = await convert("garlic-toast");
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };

    expect(await (await get(id)).json()).toEqual({
      id,
      ref: "garlic-toast",
      model: "fake:small",
      status: "queued",
      draft: null,
      error: null,
      warnings: [],
      failures: [],
    });
    await work();
    const done = (await (await get(id)).json()) as { status: string; draft: string | null; error: string | null };
    expect(done.status).toBe("done");
    expect(done.draft).toEqual(expect.any(String));
    expect(done.error).toBeNull();
  });

  test("refuse a ref the household doesn't hold, queuing nothing", async () => {
    const { convert, rows } = await setup();
    expect(await problem(await convert("nothing"))).toEqual(notFound);
    expect(await rows()).toEqual([]);
  });

  test("refuse a recipe that isn't L0", async () => {
    const { convert, work, rows } = await setup();
    await convert("garlic-toast");
    await work();
    expect(await problem(await convert("draft/garlic-toast"))).toEqual(conflict);
    expect(await rows()).toHaveLength(1);
  });

  test("refuse when no conversion model is configured, queuing nothing", async () => {
    const { convert, rows } = await setup({});
    const res = await convert("garlic-toast");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      type: `${PROBLEMS}conflict`,
      detail: "no conversion model is configured",
    });
    expect(await rows()).toEqual([]);
  });

  test("keep one household's recipes and conversions from another", async () => {
    const { theirs, convert, get } = await setup();
    const { id } = (await (await convert("garlic-toast")).json()) as { id: string };
    expect(await problem(await get(id, theirs.session))).toEqual(notFound);
    expect(await problem(await convert("garlic-toast", theirs.session))).toEqual(notFound);
  });

  test("an id that isn't a uuid is not found", async () => {
    const { get } = await setup();
    expect(await problem(await get("nope"))).toEqual(notFound);
  });

  test("refuse a body that names no ref, isn't JSON, or isn't sent as JSON", async () => {
    const { post } = await setup();
    for (const body of ["{}", '{"ref":7}', "null"]) {
      const res = await post(body);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ errors: [{ pointer: "/body/ref", code: "custom" }] });
    }
    expect((await post("{")).status).toBe(400);
    expect((await post('{"ref":"garlic-toast"}', undefined, "text/plain")).status).toBe(415);
  });

  test("need a session", async () => {
    const { app } = await setup();
    const res = await app.request("/api/v1/conversions/00000000-0000-4000-8000-000000000001");
    expect(res.status).toBe(401);
  });

  test("are in the OpenAPI document", async () => {
    const { app } = await setup();
    const paths = openApiDocument(app).paths ?? {};
    expect(paths["/api/v1/conversions"]?.post?.operationId).toBe("createConversion");
    expect(paths["/api/v1/conversions/{id}"]?.get?.operationId).toBe("getConversion");
  });
});

// Target: apps/api/test/draft-routes.test.ts
import type { Complete } from "@honestonions/conversion";
import { runDueJobs } from "@honestonions/db";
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

/** A synthetic Paprika recipe, matching the pipeline's own example. */
const toast = {
  uid: "u1",
  name: "Garlic Toast",
  ingredients: "2 slices bread\n1 tablespoon butter, softened\n1 clove garlic, minced",
  directions: "Heat the oven to 400 F.\nMix the butter and garlic, spread on the bread, and bake until golden.",
};

/** Answers "{}" to the first stage, then the pipeline's example bundle. */
const complete = (): Complete => {
  let calls = 0;
  return () => Promise.resolve({ text: calls++ === 0 ? "{}" : GOOD, costUsd: 0 });
};

interface Draft {
  ref: string;
  target: string;
  draft: string;
  version: { parents: string[] } & Record<string, unknown>;
  source: { id: string; url: string | null; ingredients: string[]; directions: string[] };
}

/** A household holding the toast as an L0 recipe, and another household that holds nothing. */
async function setup() {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db, conversionModel: "fake:small" });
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

  const send = (method: string, path: string, session = mine.session, body?: unknown) =>
    app.request(path, {
      method,
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const convert = async () => {
    await send("POST", "/api/v1/conversions", mine.session, { ref: "garlic-toast" });
    await runDueJobs(database.migratorUrl, conversionTasks(db, { complete }));
  };
  const read = (session = mine.session) => send("GET", "/api/v1/recipes/garlic-toast/draft", session);
  const reject = (session = mine.session) => send("DELETE", "/api/v1/recipes/garlic-toast/draft", session);
  const head = async () => (await (await send("GET", "/api/v1/recipes/garlic-toast")).json()) as { target: string };
  const save = (version: unknown) => send("POST", "/api/v1/recipes/garlic-toast/versions", mine.session, version);
  return { app, mine, theirs, send, convert, read, reject, head, save };
}

const problem = async (res: Response) => ({ status: res.status, type: ((await res.json()) as { type: string }).type });
const notFound = { status: 404, type: `${PROBLEMS}not-found` };

describe("a draft awaiting review", () => {
  test("is read with the head it was made from and the source text it converts", async () => {
    const { convert, read, head } = await setup();
    await convert();
    const res = await read();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Draft;
    const { target } = await head();
    expect(body).toMatchObject({ ref: "garlic-toast", target });
    expect(body.version.parents).toEqual([target]);
    expect(body.draft).toEqual(expect.any(String));
    expect(body.draft).not.toBe(target);
    expect(body.source).toEqual({
      id: expect.stringMatching(/^src-/),
      url: null,
      ingredients: ["2 slices bread", "1 tablespoon butter, softened", "1 clove garlic, minced"],
      directions: ["Heat the oven to 400 F.", "Mix the butter and garlic, spread on the bread, and bake until golden."],
    });
  });

  test("is not found before a conversion", async () => {
    const { read, reject } = await setup();
    expect(await problem(await read())).toEqual(notFound);
    expect(await problem(await reject())).toEqual(notFound);
  });

  test("is accepted by saving it, after which there is none", async () => {
    const { convert, read, save, head } = await setup();
    await convert();
    const { version, draft } = (await (await read()).json()) as Draft;
    expect((await save(version)).status).toBe(201);
    expect((await head()).target).toBe(draft);
    expect(await problem(await read())).toEqual(notFound);
  });

  test("is not found once the recipe has moved on without it", async () => {
    const { convert, read, reject, send, save, head } = await setup();
    await convert();
    const { target } = await head();
    const current = (await (await send("GET", `/api/v1/objects/${target}`)).json()) as {
      implementation: Record<string, unknown>;
    };
    const renamed = { ...current, parents: [target], implementation: { ...current.implementation, name: "Toast" } };
    expect((await save(renamed)).status).toBe(201);
    expect(await problem(await read())).toEqual(notFound);
    expect(await problem(await reject())).toEqual(notFound);
  });

  test("is rejected without touching the recipe, and only once", async () => {
    const { convert, read, reject, head } = await setup();
    await convert();
    const before = await head();
    const res = await reject();
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await problem(await read())).toEqual(notFound);
    expect(await problem(await reject())).toEqual(notFound);
    expect((await head()).target).toBe(before.target);
  });

  test("can be converted again after a rejection", async () => {
    const { convert, read, reject } = await setup();
    await convert();
    await reject();
    await convert();
    expect((await read()).status).toBe(200);
  });

  test("is one household's alone", async () => {
    const { theirs, convert, read, reject } = await setup();
    await convert();
    expect(await problem(await read(theirs.session))).toEqual(notFound);
    expect(await problem(await reject(theirs.session))).toEqual(notFound);
    expect((await read()).status).toBe(200);
  });

  test("needs a session", async () => {
    const { app } = await setup();
    const res = await app.request("/api/v1/recipes/garlic-toast/draft");
    expect(res.status).toBe(401);
  });

  test("is in the OpenAPI document", async () => {
    const { app } = await setup();
    const path = openApiDocument(app).paths?.["/api/v1/recipes/{ref}/draft"];
    expect(path?.get?.operationId).toBe("getRecipeDraft");
    expect(path?.delete?.operationId).toBe("rejectRecipeDraft");
  });
});

// Target: apps/api/test/conversion-once.test.ts
// One queued conversion costs at most one run of the model, and a ref has one in progress at a time.
import type { Complete } from "@honestonions/conversion";
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { eq } from "drizzle-orm";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { EXAMPLE_BUNDLE } from "../../../packages/conversion/src/example.ts";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { conversionTasks, queueConversion } from "../src/conversion.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";

const ORIGIN = "http://localhost";
const MODEL = "fake:small";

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

/** A model that answers "{}" then the example bundle, counting every time it is asked. */
function counted() {
  const asked = { calls: 0 };
  const complete = (): Complete => () => {
    asked.calls += 1;
    const text = asked.calls % 2 === 1 ? "{}" : JSON.stringify(EXAMPLE_BUNDLE);
    return Promise.resolve({ text, costUsd: 0 });
  };
  return { complete, asked };
}

/** A household that has imported the toast as an L0 recipe under the ref `garlic-toast`. */
async function setup() {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db, conversionModel: MODEL });
  const home = await createHousehold(db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(db, { expiresAt, householdId: home, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  const session = signUp.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

  const form = new FormData();
  const entry = gzipSync(strToU8(JSON.stringify(toast)));
  form.set("file", new File([new Uint8Array(zipSync({ "000.paprikarecipe": entry }))], "export.paprikarecipes"));
  await app.request("/api/v1/imports", { method: "POST", headers: { Cookie: session, Origin: ORIGIN }, body: form });
  await runDueJobs(database.migratorUrl, importTasks(db));

  const rows = () => withNamespace(db, home, (tx) => tx.select().from(schema.conversions));
  const post = () =>
    app.request("/api/v1/conversions", {
      method: "POST",
      headers: { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "garlic-toast" }),
    });
  const idOf = async (res: Response) => {
    expect(res.status).toBe(202);
    return ((await res.json()) as { id: string }).id;
  };
  const work = (model: ReturnType<typeof counted>) =>
    runDueJobs(database.migratorUrl, conversionTasks(db, { complete: model.complete }));
  /** Delivers the job for `conversionId` once, as the worker would on a first try or a retry. */
  const deliver = async (model: ReturnType<typeof counted>, conversionId: string) => {
    const task = conversionTasks(db, { complete: model.complete })["convert.l2"];
    if (task === undefined) throw new Error("no convert.l2 task");
    await task({ namespaceId: home, conversionId }, {} as never);
  };
  return { database, db, home, rows, post, idOf, work, deliver };
}

describe("a conversion costs one run of the model", () => {
  test("a failure after the model replied leaves it failed, and a retry doesn't ask again", async () => {
    const { database, db, home, rows, deliver } = await setup();
    // Storing the draft's new Products now fails, after the model has been paid.
    await database.migrator.query(
      "alter table products add constraint no_bread check (body->>'slug' <> 'bread') not valid",
    );
    const { id } = await queueConversion(db, home, { ref: "garlic-toast", model: MODEL });
    const model = counted();

    await deliver(model, id).catch(() => undefined);
    expect(await rows()).toMatchObject([{ status: "failed", error: "conversion failed", draft: null }]);
    const paid = model.asked.calls;
    expect(paid).toBeGreaterThan(0);

    await deliver(model, id);
    expect(model.asked.calls).toBe(paid);
  });

  test("a source body that doesn't parse fails it without asking the model", async () => {
    const { db, home, rows, deliver } = await setup();
    await withNamespace(db, home, (tx) =>
      tx.update(schema.sources).set({ body: {} }).where(eq(schema.sources.ref, "garlic-toast")),
    );
    const { id } = await queueConversion(db, home, { ref: "garlic-toast", model: MODEL });
    const model = counted();

    await deliver(model, id).catch(() => undefined);
    expect(await rows()).toMatchObject([{ status: "failed", error: "conversion failed" }]);
    expect(model.asked.calls).toBe(0);
  });

  test("a job delivered for a conversion already running fails it without asking the model", async () => {
    const { db, home, rows, deliver } = await setup();
    const { id } = await queueConversion(db, home, { ref: "garlic-toast", model: MODEL });
    // The worker that was running it died.
    await withNamespace(db, home, (tx) =>
      tx.update(schema.conversions).set({ status: "running" }).where(eq(schema.conversions.id, id)),
    );
    const model = counted();

    await deliver(model, id);
    expect(await rows()).toMatchObject([{ status: "failed", error: "conversion was interrupted" }]);
    expect(model.asked.calls).toBe(0);
  });
});

describe("a ref has one conversion in progress", () => {
  test("a second request while one is queued gets the same id and queues nothing", async () => {
    const { rows, post, idOf } = await setup();
    const first = await idOf(await post());
    expect(await idOf(await post())).toBe(first);
    expect(await rows()).toHaveLength(1);
  });

  test("two requests at once queue one conversion", async () => {
    const { rows, post, idOf } = await setup();
    const [a, b] = await Promise.all([post(), post()]);
    expect(await idOf(a)).toBe(await idOf(b));
    expect(await rows()).toHaveLength(1);
  });

  test("a running conversion also counts", async () => {
    const { db, home, rows, post, idOf } = await setup();
    const first = await idOf(await post());
    await withNamespace(db, home, (tx) =>
      tx.update(schema.conversions).set({ status: "running" }).where(eq(schema.conversions.id, first)),
    );
    expect(await idOf(await post())).toBe(first);
    expect(await rows()).toHaveLength(1);
  });

  test("once it's done or failed, the recipe can be converted again", async () => {
    const { db, home, rows, post, idOf, work } = await setup();
    const first = await idOf(await post());
    await work(counted());
    const second = await idOf(await post());
    expect(second).not.toBe(first);
    await withNamespace(db, home, (tx) =>
      tx.update(schema.conversions).set({ status: "failed" }).where(eq(schema.conversions.id, second)),
    );
    expect(await idOf(await post())).not.toBe(second);
    expect(await rows()).toHaveLength(3);
  });
});

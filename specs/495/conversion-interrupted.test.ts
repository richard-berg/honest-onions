// Target: apps/api/test/conversion-interrupted.test.ts
import type { Complete } from "@honestonions/conversion";
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { eq, sql } from "drizzle-orm";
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

const toast = {
  uid: "u1",
  name: "Garlic Toast",
  ingredients: "2 slices bread\n1 tablespoon butter, softened\n1 clove garlic, minced",
  directions: "Heat the oven to 400 F.\nMix the butter and garlic, spread on the bread, and bake until golden.",
};

/** A household that has imported the toast under the ref `garlic-toast`. */
async function setup() {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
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

  const queue = async () => (await queueConversion(db, home, { ref: "garlic-toast", model: MODEL })).id;
  const rows = () => withNamespace(db, home, (tx) => tx.select().from(schema.conversions));
  const row = async (id: string) => (await rows()).find((r) => r.id === id);
  /** Leaves a conversion as a stopped instance would: `running`, last heard from `minutes` ago. */
  const stall = (id: string, minutes: number) =>
    withNamespace(db, home, (tx) =>
      tx
        .update(schema.conversions)
        .set({ status: "running", updatedAt: sql`now() - make_interval(mins => ${minutes})` })
        .where(eq(schema.conversions.id, id)),
    );
  const work = (complete: Complete) =>
    runDueJobs(database.migratorUrl, conversionTasks(db, { complete: () => complete }));
  return { queue, rows, row, stall, work };
}

describe("an interrupted conversion", () => {
  test("can be queued again after ten minutes of silence", async () => {
    const { queue, rows, row, stall } = await setup();
    const first = await queue();
    await stall(first, 11);
    const second = await queue();
    expect(second).not.toBe(first);
    expect(await row(first)).toMatchObject({ status: "failed", error: "conversion was interrupted" });
    expect(await row(second)).toMatchObject({ status: "queued" });
    expect(await rows()).toHaveLength(2);
  });

  test("one heard from recently is still the conversion in progress", async () => {
    const { queue, rows, stall } = await setup();
    const first = await queue();
    await stall(first, 6);
    expect(await queue()).toBe(first);
    expect(await rows()).toHaveLength(1);
  });

  test("its old job doesn't run again, so the cook pays for one conversion", async () => {
    const { queue, row, stall, work } = await setup();
    const first = await queue();
    await stall(first, 11);
    const second = await queue();
    let calls = 0;
    const replies = ["{}", JSON.stringify(EXAMPLE_BUNDLE)];
    await work(() => Promise.resolve({ text: replies[Math.min(calls++, 1)] ?? "", costUsd: 0 }));
    // One conversion of this source takes three calls.
    expect(calls).toBe(3);
    expect(await row(first)).toMatchObject({ status: "failed" });
    expect(await row(second)).toMatchObject({ status: "done" });
  });

  test("a running job is heard from before each model call", async () => {
    const { queue, row, stall, work } = await setup();
    const id = await queue();
    const heard: (number | undefined)[] = [];
    let calls = 0;
    await work(async () => {
      const at = (await row(id))?.updatedAt.getTime();
      heard.push(at === undefined ? undefined : Date.now() - at);
      // As if this call took eleven minutes: the next one must not start on a stale row.
      await stall(id, 11);
      return { text: calls++ === 0 ? "{}" : JSON.stringify(EXAMPLE_BUNDLE), costUsd: 0 };
    });
    expect(heard).toHaveLength(3);
    expect(Math.max(...heard.map((ago) => ago ?? Number.POSITIVE_INFINITY))).toBeLessThan(60_000);
    expect(await row(id)).toMatchObject({ status: "done" });
  });
});

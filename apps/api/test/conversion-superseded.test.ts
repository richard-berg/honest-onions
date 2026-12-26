import type { Complete } from "@honestonions/conversion";
import { enqueueJob, runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { eq, sql } from "drizzle-orm";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "../../../packages/conversion/src/example.ts";
import { conversionTasks, queueConversion } from "../src/conversion.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";
import { getRef } from "../src/objects.ts";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const good = JSON.stringify(EXAMPLE_BUNDLE);

/** Import the pipeline's synthetic toast and run each conversion on its own worker. */
async function setup() {
  const { db, migratorUrl, migrator } = await server.freshDatabase();
  const namespaceId = await createHousehold(db, "mine");
  const toast = {
    uid: "u1",
    name: EXAMPLE_SOURCE.title,
    ingredients: EXAMPLE_SOURCE.ingredients.join("\n"),
    directions: EXAMPLE_SOURCE.steps.join("\n"),
  };
  const archive = zipSync({ "toast.paprikarecipe": gzipSync(strToU8(JSON.stringify(toast))) });
  await withNamespace(db, namespaceId, async (tx) => {
    const [row] = await tx
      .insert(schema.imports)
      .values({ namespaceId, status: "queued", archive: Buffer.from(archive).toString("base64") })
      .returning({ id: schema.imports.id });
    if (row === undefined) throw new Error("import was not stored");
    await enqueueJob(tx, "import.paprika", { namespaceId, importId: row.id });
  });
  await runDueJobs(migratorUrl, importTasks(db));

  const ref = EXAMPLE_SOURCE.id;
  const queue = async () => (await queueConversion(db, namespaceId, { ref, model: "fake:small" })).id;
  const work = (complete: Complete) => runDueJobs(migratorUrl, conversionTasks(db, { complete: () => complete }));
  const row = async (id: string) => {
    const rows = await withNamespace(db, namespaceId, (tx) =>
      tx.select().from(schema.conversions).where(eq(schema.conversions.id, id)),
    );
    return rows[0];
  };
  const draft = () => getRef(db, namespaceId, `draft/${ref}`);
  const stall = (id: string) =>
    withNamespace(db, namespaceId, (tx) =>
      tx
        .update(schema.conversions)
        .set({ updatedAt: sql`now() - interval '11 minutes'` })
        .where(eq(schema.conversions.id, id)),
    );
  const convert = () => {
    let calls = 0;
    return work(() => Promise.resolve({ text: calls++ === 0 ? "{}" : good, costUsd: 0 }));
  };
  return { db, namespaceId, migrator, queue, work, convert, row, draft, stall };
}

// A distinct Version with a Product the replacement never uses.
const late = structuredClone(EXAMPLE_BUNDLE);
for (const product of late.products) if (product.id === "bread") product.id = "white-bread";
for (const node of late.implementations[0]?.nodes ?? []) {
  if (node.product === "bread") node.product = "white-bread";
}

test.each([
  { stage: "final reply", call: 3, reply: JSON.stringify(late) },
  { stage: "analysis", call: 1, reply: "{}" },
  { stage: "provider error", call: 3, reply: new Error("model unavailable") },
])("a late $stage leaves the original interrupted and the replacement draft intact", async ({ call, reply }) => {
  const { db, namespaceId, queue, work, convert, row, draft, stall } = await setup();
  const original = await queue();
  const waiting = Promise.withResolvers<number>();
  const release = Promise.withResolvers<string | Error>();
  let calls = 0;
  const oldJob = work(async () => {
    calls += 1;
    if (calls !== call) return { text: calls === 1 ? "{}" : good, costUsd: 0 };
    waiting.resolve(calls);
    const text = await release.promise;
    if (text instanceof Error) throw text;
    return { text, costUsd: 0 };
  });

  const replace = async () => {
    expect(await Promise.race([waiting.promise, oldJob])).toBe(call);
    await stall(original);
    const replacement = await queue();
    expect(replacement).not.toBe(original);
    const interrupted = await row(original);
    expect(interrupted).toMatchObject({ status: "failed", error: "conversion was interrupted", draft: null });
    await convert();
    const completed = await row(replacement);
    expect(completed).toMatchObject({ status: "done", error: null });
    const before = await draft();
    expect(before).toMatchObject({ target: completed?.draft, seq: 1 });
    return { interrupted, replacement, completed, before };
  };

  const { interrupted, replacement, completed, before } = await replace().finally(async () => {
    release.resolve(reply);
    await oldJob;
  });
  expect(calls).toBe(call);
  expect(await row(original)).toEqual(interrupted);
  expect(await row(replacement)).toEqual(completed);
  expect(await draft()).toEqual(before);
  await withNamespace(db, namespaceId, async (tx) => {
    expect(await tx.select({ id: schema.objects.id }).from(schema.objects)).toHaveLength(2);
    expect(await tx.select().from(schema.products).where(eq(schema.products.id, "white-bread"))).toEqual([]);
  });
});

test("a failure recording completion rolls back the draft, its Version and its new Products", async () => {
  const { db, namespaceId, migrator, queue, convert, row, draft } = await setup();
  await migrator.query("alter table conversions add constraint no_completion check (status <> 'done')");
  const id = await queue();
  await convert();
  expect(await row(id)).toMatchObject({ status: "failed", error: "conversion failed", draft: null });
  expect(await draft()).toBeUndefined();
  await withNamespace(db, namespaceId, async (tx) => {
    expect(await tx.select({ id: schema.objects.id }).from(schema.objects)).toHaveLength(1);
    expect(await tx.select({ id: schema.products.id }).from(schema.products)).toEqual([{ id: EXAMPLE_SOURCE.id }]);
  });
});

import { enqueueJob, runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { eq } from "drizzle-orm";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";
import { listRefs } from "../src/objects.ts";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const recipe = (name: string, uid?: string) => ({ name, uid, ingredients: "1 slice bread", directions: "Toast it." });

async function setup() {
  const { db, migratorUrl } = await server.freshDatabase();
  const namespaceId = await createHousehold(db, "mine");

  // Seed a retry with the progress a real job committed for the first part of the archive.
  const run = async (entries: unknown[], recipes: schema.ImportRecipe[] = []) => {
    const bytes = zipSync(
      Object.fromEntries(entries.map((entry, i) => [`${i}.paprikarecipe`, gzipSync(strToU8(JSON.stringify(entry)))])),
    );
    const id = await withNamespace(db, namespaceId, async (tx) => {
      const [row] = await tx
        .insert(schema.imports)
        .values({
          namespaceId,
          archive: Buffer.from(bytes).toString("base64"),
          status: recipes.length === 0 ? "queued" : "running",
          total: recipes.length === 0 ? null : entries.length,
          imported: recipes.length,
          recipes,
        })
        .returning({ id: schema.imports.id });
      if (row === undefined) throw new Error("missing import");
      await enqueueJob(tx, "import.paprika", { namespaceId, importId: row.id });
      return row.id;
    });
    await runDueJobs(migratorUrl, importTasks(db));
    const [result] = await withNamespace(db, namespaceId, (tx) =>
      tx.select().from(schema.imports).where(eq(schema.imports.id, id)),
    );
    if (result === undefined) throw new Error("missing import");
    return result;
  };
  const refs = () => listRefs(db, namespaceId);
  return { run, refs };
}

test("a retry keeps the stored recipe without a uid and imports only the remaining recipe", async () => {
  const { run, refs } = await setup();
  const toast = recipe("Toast");
  const saved = await run([toast]);
  expect(saved.recipes).toEqual([{ ref: "toast", title: "Toast" }]);

  expect(await run([toast, recipe("Jam", "j")], saved.recipes)).toMatchObject({
    status: "done",
    total: 2,
    imported: 2,
    duplicates: 0,
    failures: [],
    recipes: [
      { ref: "toast", title: "Toast" },
      { ref: "jam", title: "Jam" },
    ],
  });
  expect((await refs()).map(({ ref }) => ref.name)).toEqual(["jam", "toast"]);
});

test("a retry keeps a second same-title recipe without a uid and counts only genuine uid duplicates", async () => {
  const { run, refs } = await setup();
  const tea = recipe("Tea", "t");
  await run([tea]);
  const prefix = [tea, recipe("Jam", "j"), recipe("More jam", "j"), { name: "Empty" }, recipe("Toast")];
  const saved = await run(prefix);
  expect(saved.recipes).toEqual([
    { ref: "jam", title: "Jam" },
    { ref: "toast", title: "Toast" },
  ]);

  const second = { ...recipe("Toast"), ingredients: "2 slices bread" };
  expect(await run([...prefix, second, recipe("Jam again", "j")], saved.recipes)).toMatchObject({
    status: "done",
    total: 7,
    imported: 3,
    duplicates: 3,
    failures: [{ index: 3, name: "Empty" }],
    recipes: [...saved.recipes, { ref: "toast-2", title: "Toast" }],
  });
  const held = await refs();
  expect(held.map(({ ref }) => ref.name)).toEqual(["jam", "tea", "toast", "toast-2"]);
  const other = held.find(({ ref }) => ref.name === "toast-2");
  expect(other?.version.implementation.raw_ingredients).toEqual([second.ingredients]);
});

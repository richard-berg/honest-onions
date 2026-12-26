import { enqueueJob, runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { versionId } from "@honestonions/recipe-schema";
import { eq } from "drizzle-orm";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, expect, test } from "vitest";
import { commitVersions } from "../src/commit.ts";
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

  // Supply previously committed refs to resume an import after the worker stopped.
  const run = async (entries: unknown[], recipes: schema.ImportRecipe[] = []) => {
    const bytes = zipSync(
      Object.fromEntries(entries.map((entry, i) => [`${i}.paprikarecipe`, gzipSync(strToU8(JSON.stringify(entry)))])),
    );
    const id = await withNamespace(db, namespaceId, async (tx) => {
      const [row] = await tx
        .insert(schema.imports)
        .values({
          namespaceId,
          createdAt: new Date("2026-12-20T12:00:00Z"),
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
  return { db, namespaceId, run, refs };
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

test("two interrupted attempts that both stored Toast still leave Jam to import", async () => {
  const { run, refs } = await setup();
  const toast = recipe("Toast");
  const first = await run([toast]);
  const retry = await run([toast]);
  const saved = [...first.recipes, ...retry.recipes];
  expect(saved.map(({ ref }) => ref)).toEqual(["toast", "toast-2"]);

  const result = await run([toast, recipe("Jam", "j")], saved);
  expect((await refs()).map(({ ref }) => ref.name)).toEqual(["jam", "toast", "toast-2"]);
  expect(result).toMatchObject({
    status: "failed",
    error: "import failed",
    archive: null,
    recipes: [...saved, { ref: "jam", title: "Jam" }],
  });
  expect(await run([recipe("Jam", "j")])).toMatchObject({ imported: 0, duplicates: 1 });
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
  expect(held.find(({ ref }) => ref.name === "toast-2")?.version.implementation.raw_ingredients).toEqual([
    second.ingredients,
  ]);
});

test("a retry recognizes the imported first Version after the cook edits the recipe", async () => {
  const { db, namespaceId, run, refs } = await setup();
  const toast = recipe("Toast");
  const saved = await run([toast]);
  const [original] = await refs();
  if (original === undefined) throw new Error("missing toast");
  const edited = {
    ...original.version,
    parents: [original.ref.target],
    implementation: { ...original.version.implementation, name: "Edited toast" },
  };
  const target = versionId(edited);
  const change = await commitVersions(db, namespaceId, {
    versions: [{ body: edited }],
    moves: [{ name: "toast", expected: original.ref.target, target }],
  });
  expect(change.ok).toBe(true);

  expect(await run([toast], saved.recipes)).toMatchObject({ status: "done", imported: 1, duplicates: 0 });
  expect(await refs()).toMatchObject([{ ref: { name: "toast", target, seq: 2 } }]);
});

test.each([{ servings: "2" }, { source_url: "https://example.com/other" }])(
  "a saved copy cannot stand in for a different same-title entry (%o)",
  async (difference) => {
    const { run, refs } = await setup();
    const toast = recipe("Toast");
    const saved = await run([toast, toast]);
    const result = await run([toast, { ...toast, ...difference }], saved.recipes);
    expect(result).toMatchObject({ status: "failed", error: "import failed", recipes: saved.recipes });
    expect((await refs()).map(({ ref }) => ref.name)).toEqual(["toast", "toast-2"]);
  },
);

test("an extra saved copy cannot take the ref of an unseen recipe with the same title and a uid", async () => {
  const { run, refs } = await setup();
  const toast = recipe("Toast");
  const saved = await run([toast, toast]);
  const other = recipe("Toast", "unseen");
  const result = await run([toast, other], saved.recipes);
  expect(result).toMatchObject({
    status: "failed",
    error: "import failed",
    recipes: [...saved.recipes, { ref: "toast-3", title: "Toast" }],
  });
  expect(await run([other])).toMatchObject({ imported: 0, duplicates: 1 });
  expect((await refs()).map(({ ref }) => ref.name)).toEqual(["toast", "toast-2", "toast-3"]);
});

test("only occurrences stored by this import count toward its identical recipes without uids", async () => {
  const { run, refs } = await setup();
  const toast = recipe("Toast");
  await run([toast]);
  const saved = await run([toast]);
  expect(saved.recipes).toEqual([{ ref: "toast-2", title: "Toast" }]);

  expect(await run([toast, toast], saved.recipes)).toMatchObject({
    status: "done",
    total: 2,
    imported: 2,
    duplicates: 0,
    recipes: [...saved.recipes, { ref: "toast-3", title: "Toast" }],
  });
  expect((await refs()).map(({ ref }) => ref.name)).toEqual(["toast", "toast-2", "toast-3"]);
});

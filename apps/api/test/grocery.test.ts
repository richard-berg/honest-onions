// Target: apps/api/test/grocery.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestDatabase, type TestServer } from "@honestonions/db/testing";
import { expand } from "@honestonions/engines/core";
import { shoppingList } from "@honestonions/engines/scale";
import { localReferenceId, Version, versionId } from "@honestonions/recipe-schema";
import { sync } from "@honestonions/household-sync";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DOUGH, PIE, pies, library, versionOf, groceryHouseholds, type Item } from "./grocery-fixture.ts";
import { moveRef } from "../src/objects.ts";
import { openApiDocument } from "../src/openapi.ts";

const PROBLEMS = "https://honestonions.org/problems/";

/** The shopping lines of these recipes' expansions taken together, which is what merging means. */
const together = (...ids: string[]) =>
  shoppingList(
    { ...expand(library, DOUGH), nodes: ids.flatMap((id) => expand(library, id).nodes), dropped: [] },
    library,
  ).lines;

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function setup(existing?: TestDatabase) {
  return groceryHouseholds(existing ?? (await server.freshDatabase()));
}

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

const byProduct = (items: Item[]) =>
  Object.fromEntries(items.map((i) => [String(i.product), { totals: i.totals, unquantified: i.unquantified }]));
const expected = (lines: ReturnType<typeof together>) =>
  Object.fromEntries(
    lines.map((l) => [l.product, { totals: [...l.totals], unquantified: l.unquantified.map((u) => u.text) }]),
  );

describe("pantry preview for one shopping run", () => {
  const path = "/grocery/preview";
  test("deducts once from combined demand and never changes the list", async () => {
    const { send, items, addRecipe } = await setup();
    await addRecipe("pie-dough");
    await addRecipe("pie-dough");
    const original = await items();
    const butter = original.find((item) => item.product === "p-s5n6zst43dr");
    if (!butter) throw new Error("missing butter");
    const preview = async (qty: string) => {
      const response = await send("POST", path, { stock: [{ id: butter.id, qty }] });
      expect(response.status).toBe(200);
      return response.json();
    };
    // Two batches use five sticks in all. Stock must not be applied separately to each batch.
    expect(await preview("3 {stick}")).toEqual({
      items: [{ id: butter.id, totals: ["2 sticks"], used: ["3 sticks"], surplus: [], unquantified: [] }],
    });
    // After spending 3½ of the five sticks, a two-stick purchase leaves half a stick.
    expect(await preview("7/2 {stick}")).toMatchObject({ items: [{ surplus: ["½ stick"] }] });
    expect(await preview("9 {stick}")).toMatchObject({ items: [{ totals: [], used: ["5 sticks"] }] });
    expect(await preview("9 {box}")).toMatchObject({ items: [{ totals: butter.totals, used: [] }] });
    expect(await items()).toEqual(original);
  });
  test("rejects invalid and duplicate balances and hides checked, manual and other household rows", async () => {
    const { send, theirs, addRecipe, addText } = await setup();
    const [id] = await addRecipe("pie-dough");
    if (!id) throw new Error("missing grocery item");
    const entry = { id, qty: "1 g" };
    const request = (stock: unknown[], session?: string) => send("POST", path, { stock }, session);
    for (const qty of ["~1 g", "1-3 g", ">=1/2 g", "5 Cel", "1/0 g", "unknown", "1".repeat(257)]) {
      const response = await request([{ id, qty }]);
      expect(await problemOf(response, 422, "validation-failed")).toMatchObject({
        errors: [{ pointer: "/body/stock/0/qty" }],
      });
    }
    await problemOf(await request([entry, { ...entry, id: id.toUpperCase() }]), 422, "validation-failed");
    await problemOf(await request([entry], theirs.session), 404, "not-found");
    await problemOf(await request([entry, { ...entry, id: await addText("butter") }]), 404, "not-found");
    expect((await send("PATCH", "/grocery/" + id, { checked: true })).status).toBe(204);
    await problemOf(await request([entry]), 404, "not-found");
  });
});

describe("grocery list API", () => {
  test("adds a recipe's shopping list, one unchecked item per Product", async () => {
    const { items, addRecipe } = await setup();
    const ids = await addRecipe("pie-dough");
    const list = await items();
    expect(list.map((i) => i.id).sort()).toEqual([...ids].sort());
    expect(byProduct(list)).toEqual(expected(together(DOUGH)));
    expect(list.every((i) => !i.checked && i.recipes.join() === "pie-dough")).toBe(true);
    for (const item of list) expect(item.text).not.toBe("");
  });

  test("merges lines with the same Product across recipes, through the shopping list's own totals", async () => {
    const { items, addRecipe } = await setup();
    await addRecipe("pie-dough");
    const first = await items();
    await addRecipe("apple-pie");
    await addRecipe("pie-dough");
    const list = await items();
    expect(byProduct(list)).toEqual(expected(together(DOUGH, PIE, DOUGH)));
    expect(new Set(list.map((i) => i.product)).size).toBe(list.length);
    const shared = first[0];
    expect(list.find((i) => i.product === shared?.product)?.id).toBe(shared?.id);
    expect([...(list.find((i) => i.product === shared?.product)?.recipes ?? [])].sort()).toEqual([
      "apple-pie",
      "pie-dough",
    ]);
  });

  test("adds the household Cook's saved Version, scale and choices even after the recipe changes", async () => {
    const { send, mine, theirs, items, db } = await setup();
    const params = { [Object.keys(versionOf(PIE).implementation.params)[0] ?? ""]: "2 {pie}" };
    const choose = { syrup: "sorghum" };
    const ref = "apple-pie";
    const started = await send("POST", "/cooks", { ref, params, choose, serveBy: "2030-05-12T18:00:00Z" });
    expect(started.status).toBe(201);
    const { id: cook } = (await started.json()) as { id: string };
    expect(
      await moveRef(db, mine.id, {
        name: ref,
        expected: versionId(versionOf(PIE)),
        target: versionId(versionOf(DOUGH)),
      }),
    ).toMatchObject({ ok: true });
    const url = "/grocery/from-cook";
    await problemOf(await send("POST", url, { cook }, theirs.session), 404, "not-found");
    await problemOf(await send("POST", url, { cook, choose: { syrup: "maple" } }), 422, "validation-failed");
    await problemOf(await send("POST", url, { cook: "bad-id" }), 422, "validation-failed");
    expect(await items()).toEqual([]);
    expect((await send("POST", url, { cook })).status).toBe(201);
    const list = await items();
    const wanted = expected(shoppingList(expand(library, PIE, { params, choose }), library).lines);
    expect(wanted).not.toEqual(expected(shoppingList(expand(library, PIE, { params }), library).lines));
    expect(byProduct(list)).toEqual(wanted);
    expect(list.every((item) => item.recipes.length === 1 && item.recipes[0] === ref)).toBe(true);
    expect(await items(theirs.session)).toEqual([]);
  });

  test("a Cook from an unstructured import has no grocery lines to add", async () => {
    const { send, items } = await setup();
    const started = await send("POST", "/cooks", { ref: "toast", serveBy: "2030-05-12T18:00:00Z" });
    expect(started.status).toBe(201);
    const { id: cook } = (await started.json()) as { id: string };
    const url = "/grocery/from-cook";
    await problemOf(await send("POST", url, { cook }, ""), 401, "unauthorized");
    const response = await send("POST", url, { cook });
    expect(await problemOf(response, 422, "validation-failed")).toMatchObject({ errors: [{ pointer: "/body/cook" }] });
    expect(await items()).toEqual([]);
  });

  test("uses the chosen params", async () => {
    const { items, addRecipe } = await setup();
    const impl = versionOf(PIE).implementation;
    const name = Object.keys(impl.params)[0] ?? "";
    const value = "3 {pie}";
    await addRecipe("apple-pie", { params: { [name]: value } });
    const scaled = shoppingList(expand(library, PIE, { params: { [name]: value } }), library).lines;
    expect(byProduct(await items())).toEqual(expected(scaled));
    expect(expected(scaled)).not.toEqual(expected(together(PIE)));
  });

  test("the recipe view offers each use's own choices even when the two crusts share a batch", async () => {
    const { send, store, items, addRecipe } = await setup();
    const dough = localReferenceId("p", "pie-dough");
    const sugar = localReferenceId("p", "sugar-toasted");
    const mix = localReferenceId("t", "mix");
    const crust = Version.parse({
      format: pies.format,
      parents: [],
      lock: {},
      implementation: {
        id: "crust",
        params: { count: { kind: "scale", default: "1 {crust}" } },
        produces: [{ port: "out", product: dough }],
        nodes: [
          {
            id: "base",
            kind: "choice",
            options: { thick: { product: dough, qty: "200 g" }, thin: { product: dough, qty: "100 g" } },
            default: "thick",
          },
          { id: "sugar", kind: "input", product: sugar, qty: "5 g" },
          { id: "mix", kind: "op", in: ["base", "sugar"], technique: mix, text: "Mix in sugar." },
          {
            id: "sweet",
            kind: "choice",
            default: "omit",
            options: { include: { inline: ["sugar", "mix"], result: "mix" }, omit: { inline: [], result: "base" } },
          },
        ],
        outputs: { out: { from: "sweet" } },
      },
    });
    await store("crust", crust);
    const use = {
      kind: "use",
      product: dough,
      qty: "1 {crust}",
      measured: "after",
      select: { implementation: "crust" },
    };
    const ref = "two-crusts";
    await store(
      ref,
      Version.parse({
        format: pies.format,
        parents: [],
        lock: { bottom: versionId(crust), top: versionId(crust) },
        implementation: {
          id: ref,
          params: { pies: { kind: "scale", default: "1 {pie}" } },
          produces: [{ port: "out", product: localReferenceId("p", "apple-pie") }],
          nodes: [
            { ...use, id: "bottom", choose: { base: "thick" } },
            { ...use, id: "top" },
            { id: "assemble", kind: "op", technique: mix, in: ["bottom", "top"], text: "Assemble." },
          ],
          outputs: { out: { from: "assemble" } },
        },
      }),
    );
    const params = { pies: "2 {pie}" };
    const view = async (choose: Record<string, string>) => {
      const query = new URLSearchParams({ param: "pies=2 {pie}" });
      for (const [path, option] of Object.entries(choose)) query.append("choose", path + "=" + option);
      const response = await send("GET", "/recipes/" + ref + "/view?" + query.toString());
      expect(response.status).toBe(200);
      return (await response.json()) as { choices: { path: string }[] };
    };
    const plain = await view({});
    expect(plain).toMatchObject({
      issues: [],
      choices: expect.arrayContaining([
        expect.objectContaining({ path: "batch:crust", option: "together" }),
        expect.objectContaining({ path: "bottom/base", by: "parent" }),
        expect.objectContaining({ path: "top/base", by: "default" }),
      ]),
    });
    for (const part of ["top", "bottom"])
      expect(plain.choices).toContainEqual(expect.objectContaining({ path: part + "/sweet", option: "omit" }));
    const choose = { "top/sweet": "include" };
    const sweetTop = await view(choose);
    expect(sweetTop.choices.map((c) => c.path)).not.toContain("batch:crust");
    expect(sweetTop).toMatchObject({
      issues: [],
      choices: expect.arrayContaining([expect.objectContaining({ path: "bottom/sweet", option: "omit" })]),
    });
    await addRecipe(ref, { params, choose });
    expect((await items()).find((item) => item.product === sugar)?.totals).toEqual(["10 g"]);
    const both = await view({ ...choose, "bottom/sweet": "include" });
    expect(both.choices.map((c) => c.path)).toContain("batch:crust");
    expect(both).toMatchObject({
      issues: [],
      shopping: expect.arrayContaining([expect.objectContaining({ product: sugar, totals: ["20 g"] })]),
    });
  });

  test("a checked item stays as it is, and a later add starts a new one", async () => {
    const { items, addRecipe, send } = await setup();
    await addRecipe("pie-dough");
    const [first] = await items();
    expect((await send("PATCH", `/grocery/${first?.id}`, { checked: true })).status).toBe(204);
    await addRecipe("pie-dough");
    const same = (await items()).filter((i) => i.product === first?.product);
    expect(same.map((i) => i.checked).sort()).toEqual([false, true]);
    expect(same.find((i) => i.checked)).toEqual({ ...first, checked: true });
    expect((await send("PATCH", `/grocery/${first?.id}`, { checked: false })).status).toBe(204);
    expect((await items()).find((i) => i.id === first?.id)?.checked).toBe(false);
  });

  test("manual items are free text, and are never merged", async () => {
    const { items, addText } = await setup();
    const a = await addText("paper towels");
    await addText("paper towels");
    const list = await items();
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      id: a,
      product: null,
      text: "paper towels",
      checked: false,
      totals: [],
      unquantified: [],
      recipes: [],
    });
  });

  test("deletes one item, and clears the checked ones", async () => {
    const { items, addText, send } = await setup();
    const a = await addText("a");
    const b = await addText("b");
    const c = await addText("c");
    expect((await send("DELETE", `/grocery/${a}`)).status).toBe(204);
    expect((await items()).map((i) => i.id)).toEqual([b, c]);
    await send("PATCH", `/grocery/${b}`, { checked: true });
    expect((await send("POST", "/grocery/clear-checked")).status).toBe(204);
    expect((await items()).map((i) => i.id)).toEqual([c]);
  });

  test("one household never sees or changes another's list", async () => {
    const { items, addText, send, theirs } = await setup();
    const id = await addText("mine only");
    expect(await items(theirs.session)).toEqual([]);
    await problemOf(await send("PATCH", `/grocery/${id}`, { checked: true }, theirs.session), 404, "not-found");
    await problemOf(await send("DELETE", `/grocery/${id}`, undefined, theirs.session), 404, "not-found");
    await send("POST", "/grocery/clear-checked", undefined, theirs.session);
    expect(await items()).toHaveLength(1);
  });

  test.each(["/grocery/from-recipe", "/cooks"])(
    "%s refuses invalid source keys and values without changing a readable list",
    async (path) => {
      const { addRecipe, db, mine, send, items, store } = await setup();
      // A state parameter accepts arbitrary text, so quantity validation cannot mask the failure.
      const dough = versionOf(DOUGH);
      const impl = dough.implementation;
      const params = { ...impl.params, fruit: { kind: "state", default: "pear" } };
      const ref = "fruit-dough";
      await store(ref, Version.parse({ ...dough, implementation: { ...impl, params } }));
      await addRecipe(ref, { params: { fruit: "🍎" }, choose: { "fruit🍐": "🍎" } });
      const list = await items();
      const read = () => sync(db, mine.id, { cursor: 0, ops: [] });
      const before = await read();
      const recipe = path === "/cooks" ? { ref, serveBy: "2030-05-12T18:00:00Z" } : { ref };
      for (const invalid of ["\ud800", "\udfff", "\u0000"]) {
        for (const field of ["choose", "params"]) {
          for (const map of [{ fruit: invalid }, { [invalid]: "value" }, { ["__proto__"]: invalid }]) {
            const response = await send("POST", path, { ...recipe, [field]: map });
            expect(await problemOf(response, 422, "validation-failed")).toMatchObject({
              errors: [{ pointer: "/body/" + field, code: "custom" }],
            });
          }
        }
      }
      expect(await read()).toEqual(before);
      expect(await items()).toEqual(list);
      expect(await withNamespace(db, mine.id, (tx) => tx.$count(schema.cooks))).toBe(0);
    },
  );

  test("refuses invalid manual item text without advancing the cursor", async () => {
    const { addText, db, mine, send, items } = await setup();
    await addText("Pears 🍐");
    const list = await items();
    for (const invalid of ["\ud800", "\udfff", "\u0000"]) {
      const response = await send("POST", "/grocery", { text: "Apple" + invalid });
      expect(await problemOf(response, 422, "validation-failed")).toMatchObject({
        errors: [{ pointer: "/body/text", code: "custom" }],
      });
    }
    expect(await sync(db, mine.id, { cursor: 1, ops: [] })).toEqual({ cursor: 1, rows: [] });
    expect(await items()).toEqual(list);
  });

  test("refuses what it can't add", async () => {
    const { send, items } = await setup();
    await problemOf(await send("POST", "/grocery", { text: "  " }), 422, "validation-failed");
    await problemOf(await send("POST", "/grocery/from-recipe", { ref: "no-such" }), 404, "not-found");
    const l0 = await send("POST", "/grocery/from-recipe", { ref: "toast" });
    expect(await problemOf(l0, 422, "validation-failed")).toMatchObject({ errors: [{ pointer: "/body/ref" }] });
    const bad = await send("POST", "/grocery/from-recipe", { ref: "apple-pie", params: { nope: "1" } });
    expect(await problemOf(bad, 422, "validation-failed")).toMatchObject({ errors: [{ pointer: "/body/params" }] });
    await problemOf(await send("PATCH", "/grocery/not-a-uuid", { checked: true }), 404, "not-found");
    expect(await items()).toEqual([]);
  });

  test("needs a session", async () => {
    const { app } = await setup();
    await problemOf(await app.request("/api/v1/grocery"), 401, "unauthorized");
  });

  test("is in the OpenAPI document", async () => {
    const { app } = await setup();
    const paths = openApiDocument(app).paths ?? {};
    expect(Object.keys(paths)).toEqual(
      expect.arrayContaining([
        "/api/v1/grocery",
        "/api/v1/grocery/from-recipe",
        "/api/v1/grocery/from-cook",
        "/api/v1/grocery/clear-checked",
        "/api/v1/grocery/{id}",
      ]),
    );
  });
});

test("the upgrade keeps grocery order, repeated pinned sources and separate household cursors", async () => {
  const migrations = readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../../../packages/db/migrations/", import.meta.url)),
  });
  const previous = await server.freshDatabase({ migrated: false });
  await previous.migrator.query(
    migrations
      .slice(0, 21)
      .flatMap((m) => m.sql)
      .join("\n"),
  );
  const { db, mine, theirs, items, addRecipe, send } = await setup(previous);
  const id = "00000000-0000-4000-8000-000000000001";
  const manual = "00000000-0000-4000-8000-000000000002";
  const removed = "00000000-0000-4000-8000-000000000003";
  const product = "p-s5n6zst43dr";
  const at = "2026-01-02T10:11:12.123456Z";
  const version = versionId(versionOf(DOUGH));
  const source = Array.from({ length: 12 }, (_, i) => ({
    ref: "batch-" + String(i === 4 ? 1 : i),
    version,
    params: { crusts: "2 {crust}" },
    choose: { syrup: "sorghum" },
  }));
  await withNamespace(db, mine.id, (tx) =>
    tx.execute(sql`
    insert into grocery_items (namespace_id, id, text, product, source, checked, created_at) values
      (${mine.id}, ${manual}, 'paper towels', null, '[]', true, ${at}),
      (${mine.id}, ${id}, 'Butter', ${product}, ${JSON.stringify(source)}, false, ${at})
  `),
  );
  await withNamespace(db, theirs.id, (tx) =>
    tx.execute(sql`
    insert into grocery_items (namespace_id, id, text) values (${theirs.id}, ${id}, 'rice')
  `),
  );
  // The same UUID can identify another kind. A deleted grocery elsewhere on
  // the same list still has to beat retries after the conversion.
  const pantry = { type: "put", kind: "pantry", opId: id, rowId: id, fields: { amount: "1 kg" } } as const;
  const before = await sync(db, mine.id, {
    cursor: 0,
    ops: [pantry, { type: "delete", kind: "grocery", opId: removed, rowId: removed }],
  });
  expect(before.cursor).toBe(2);
  await previous.migrator.query(migrations[21]!.sql.join("\n"));
  const changes = await sync(db, mine.id, { cursor: before.cursor, ops: [pantry] });
  expect(changes.cursor).toBe(4);
  expect(changes.rows).toMatchObject([
    { rowId: id, kind: "grocery", deleted: false, fields: { text: "Butter", product, checked: false } },
    { rowId: manual, kind: "grocery", deleted: false, fields: { text: "paper towels", product: null, checked: true } },
  ]);
  for (const [i, entry] of source.entries()) {
    expect(JSON.parse(String(changes.rows[0]?.fields[`source:${String(i + 1)}`]))).toEqual(entry);
  }
  expect((await sync(db, mine.id, { cursor: 0, ops: [] })).rows).toEqual([...before.rows, ...changes.rows]);
  expect(
    (
      await withNamespace(db, mine.id, (tx) =>
        tx.execute(sql`
    select row_id from household_sync_rows where created_at = ${at} order by row_id`),
      )
    ).rows,
  ).toEqual([{ row_id: id }, { row_id: manual }]);
  const refs = [...new Set(source.map((s) => s.ref))];
  expect(await items()).toMatchObject([
    {
      id,
      product,
      checked: false,
      recipes: refs,
      totals: expected(together(...source.map(() => DOUGH)))[product]?.totals,
    },
    { id: manual, product: null, text: "paper towels", checked: true, recipes: [], totals: [] },
  ]);
  expect(await items(theirs.session)).toMatchObject([{ id, text: "rice" }]);
  expect((await sync(db, theirs.id, { cursor: 0, ops: [] })).cursor).toBe(1);
  const preview = await send("POST", "/grocery/preview", { stock: [{ id, qty: "1 {stick}" }] });
  expect(await preview.json()).toMatchObject({ items: [{ id, totals: ["29 sticks"] }] });
  expect(await addRecipe("pie-dough")).toContain(id);
  expect((await items())[0]).toMatchObject({ id, recipes: [...refs, "pie-dough"] });
});

test("web and sync read the same edits and delete markers", async () => {
  const { db, mine, addText, send, items } = await setup();
  const read = (cursor: number) => sync(db, mine.id, { cursor, ops: [] });
  const id = await addText("milk");
  const fields = { text: "milk", product: null, checked: false };
  const row = { kind: "grocery", rowId: id, deleted: false, fields };
  expect(await read(0)).toEqual({ cursor: 1, rows: [row] });
  await sync(db, mine.id, {
    cursor: 1,
    ops: [{ type: "put", kind: "grocery", rowId: id, opId: id, fields: { text: "oat milk" } }],
  });
  expect(await items()).toMatchObject([{ id, text: "oat milk" }]);
  expect((await send("PATCH", "/grocery/" + id.toUpperCase(), { checked: true })).status).toBe(204);
  expect(await read(2)).toEqual({
    cursor: 3,
    rows: [{ ...row, fields: { ...fields, checked: true, text: "oat milk" } }],
  });
  expect((await send("POST", "/grocery/clear-checked")).status).toBe(204);
  const deleted = { ...row, fields: {}, deleted: true };
  expect(await read(3)).toEqual({ cursor: 4, rows: [deleted] });
  expect((await send("DELETE", "/grocery/" + id)).status).toBe(404);
  const other = await addText("honey");
  expect((await send("DELETE", "/grocery/" + other)).status).toBe(204);
  expect(await read(4)).toEqual({ cursor: 6, rows: [{ ...deleted, rowId: other }] });
  expect(await items()).toEqual([]);
});

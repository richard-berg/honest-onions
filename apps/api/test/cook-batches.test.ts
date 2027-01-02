import { readFileSync } from "node:fs";
import { schema, withNamespace } from "@honestonions/db";
import { buildLibrary, expand, resolveEquipment } from "@honestonions/engines/core";
import { Bundle, FORMAT, Version, localReferenceId, parseStrictJson, versionId } from "@honestonions/recipe-schema";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { cookBatches } from "../src/cook-batches.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { registry } from "../src/references.ts";
import {
  assignments,
  batchHouseholds,
  changes,
  checked,
  equipment,
  first,
  liner,
  recipe,
  selection,
  serveBy,
  snapshot,
  stock,
} from "./cook-batch-fixture.ts";
import { startTestServer, type TestServer } from "./grocery-fixture.ts";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function setup() {
  return batchHouseholds(await server.freshDatabase());
}

test("uses only the Cook's selected Version, scale, choices and confirmed physical items, through replay and rescheduling", async () => {
  const { db, mine, start, confirm, send } = await setup();
  const kitchenRevision = await confirm();
  const path = "/cooks/" + (await start());
  const batches = path + "/batches";
  const skipped = "/cooks/" + (await start("omit")) + "/batches";
  expect(await checked(await send("GET", skipped))).toEqual({ revision: null, confirmed: true, operations: [] });
  expect((await send("PUT", skipped, changes(null))).status).toBe(422);

  const original = await checked(await send("GET", batches));
  expect(original).toMatchObject({
    revision: null,
    confirmed: true,
    operations: [
      {
        path: "pack",
        slot: "vessel",
        text: expect.stringContaining("Pack"),
        sources: [{ from: "stock", name: "Stock", amount: expect.any(String) }],
        items: [
          { row: 1, unit: 0, name: "Dutch oven" },
          { row: 1, unit: 1, name: "Dutch oven" },
        ],
        assignments: [],
        issues: [expect.stringContaining("explicit item")],
      },
    ],
  });
  expect(original.operations[0]).not.toHaveProperty("plan");
  expect(original.operations[0]).not.toHaveProperty("from");
  expect(JSON.stringify(original)).not.toMatch(/private|nominal|1 L|Oven/);
  expect(JSON.stringify(original)).not.toContain(kitchenRevision);
  const before = await (await send("GET", path + "/replan?at=" + serveBy)).json();
  await confirm(kitchenRevision);
  const next = Version.parse({
    ...recipe,
    parents: [versionId(recipe)],
    implementation: {
      ...recipe.implementation,
      nodes: [recipe.implementation.nodes[0]],
      outputs: { out: { from: "stock" } },
    },
  });
  const target = versionId(next);
  expect(await putVersion(db, mine.id, target, next)).toMatchObject({ ok: true });
  expect(await moveRef(db, mine.id, { name: "portion", expected: versionId(recipe), target })).toMatchObject({
    ok: true,
  });
  expect(await checked(await send("GET", batches))).toEqual(original);

  const saved = await checked(await send("PUT", batches, changes(null)));
  expect(saved).toMatchObject({
    revision: expect.any(String),
    operations: [
      {
        ...selection,
        assignments,
        issues: [],
        plan: {
          demand: "21/10 L",
          batches: "3",
          rounds: "2",
          consumables: [{ product: liner, name: "Liner", qty: "3 {liner}" }],
        },
      },
    ],
  });
  expect(await (await send("GET", path + "/replan?at=" + serveBy)).json()).toEqual(before);
  expect(
    (await send("PUT", path + "/serve-time", { expected: serveBy, serveBy: "2026-12-26T18:00:00.000Z" })).status,
  ).toBe(204);
  const cook = await (await send("GET", path)).json();
  expect(cook).not.toHaveProperty("timeline.batchBindings");
  expect(JSON.stringify(cook)).not.toContain(saved.revision);
  expect(await checked(await send("GET", batches))).toEqual(saved);
});

test("reports gaps without filling in missing items, usable limits, conversions or a partial last batch", async () => {
  const { start, confirm, send } = await setup();
  await confirm();
  const path = "/cooks/" + (await start()) + "/batches";
  let expected: string | null = null;
  for (const [rows, reason] of [
    [[], "explicit item"],
    [[{ batch: 1, row: 1, unit: 0 }], "usable fill limit"],
    [[first, { ...first, batch: 2 }], "expected 3"],
    [[first, { ...first, batch: 2 }, { batch: 3, row: 1, unit: 0 }], "usable fill limit"],
    [[{ ...first, usableCapacity: "500 g" }], "not comparable"],
    [[{ ...first, usableCapacity: "~1 L" }], "usable fill limit"],
  ] as const) {
    const saved = await checked(await send("PUT", path, changes(expected, rows)));
    expect(saved.revision).not.toBe(expected);
    expected = saved.revision;
    expect(saved.operations[0]).toMatchObject({ assignments: rows, issues: [expect.stringContaining(reason)] });
    expect(saved.operations[0]).not.toHaveProperty("plan");
    expect(await checked(await send("GET", path))).toEqual(saved);
  }
});

test("a template or an older unconfirmed snapshot cannot assign even one item from a later profile", async () => {
  const { db, mine, start, confirm, send } = await setup();
  const template = await start();
  await confirm();
  const legacy = await start();
  await withNamespace(db, mine.id, (tx) =>
    tx
      .update(schema.cooks)
      .set({ timeline: sql`${schema.cooks.timeline} - 'kitchenRevision'` })
      .where(eq(schema.cooks.id, legacy)),
  );
  for (const id of [template, legacy]) {
    const path = "/cooks/" + id + "/batches";
    expect(await checked(await send("GET", path))).toMatchObject({ confirmed: false, operations: [{ items: [] }] });
    expect((await send("PUT", path, changes(null))).status).toBe(422);
  }
});

test("rejects foreign Cooks, invented options, invalid fields and duplicate selections without replacing a save", async () => {
  const { start, confirm, send, theirs } = await setup();
  await confirm();
  const path = "/cooks/" + (await start()) + "/batches";
  expect((await send("GET", path, undefined, theirs.session)).status).toBe(404);
  expect((await send("PUT", path, changes(null), theirs.session)).status).toBe(404);
  expect((await send("GET", "/cooks/bogus/batches")).status).toBe(404);
  const saved = await checked(await send("PUT", path, changes(null)));
  const good = { ...selection, assignments };
  for (const operations of [
    [good, good],
    [{ ...good, path: "missing" }],
    [{ ...good, slot: "other" }],
    [{ ...good, from: "liner" }],
    [{ ...good, from: "unknown" }],
    [{ ...good, confirmed: true }],
    [{ ...good, assignments: [first, first] }],
    ...[
      { row: 0 },
      { unit: 2 },
      { row: 9 },
      { batch: 2 },
      { batch: 0 },
      { unit: -1 },
      { usableCapacity: 1 },
      { usableCapacity: "1.0 L" },
      { nominal: "1 L" },
    ].map((over) => [{ ...selection, assignments: [{ ...first, ...over }] }]),
  ])
    expect((await send("PUT", path, { expected: saved.revision, operations })).status).toBe(422);
  expect(await checked(await send("GET", path))).toEqual(saved);
});

test("only one save can win at each revision, including the first save and clearing", async () => {
  const { start, confirm, send } = await setup();
  await confirm();
  const path = "/cooks/" + (await start("include", "2 L")) + "/batches";
  let expected: string | null = null;
  for (const count of [2, 0]) {
    const operations = count ? changes(expected, assignments.slice(0, count)).operations : [];
    const save = () => send("PUT", path, { expected, operations });
    const replies = await Promise.all([save(), save()]);
    expect(replies.map((res) => res.status).sort()).toEqual([200, 409]);
    const saved = await checked(replies.find((res) => res.status === 200)!);
    expect(saved.revision).not.toBe(expected);
    expected = saved.revision;
    expect(saved.operations[0]).toMatchObject(count ? { plan: { batches: "2", rounds: "1" } } : { assignments: [] });
    expect(await checked(await send("GET", path))).toEqual(saved);
  }
  expect((await send("PUT", path, changes(null))).status).toBe(409);
});

const revision = "00000000-0000-4000-8000-000000000001";

test("the guava bowl has no measured pre-charge demand, even with a single confirmed siphon", () => {
  const fixture = readFileSync(new URL("../../../fixtures/recipes/plated.json", import.meta.url), "utf8");
  const library = buildLibrary([Bundle.parse(parseStrictJson(fixture))]);
  const exp = expand(library, "guava-alinea");
  const kitchen = resolveEquipment({ ...snapshot, format: FORMAT, items: [{ type: equipment("siphon") }] }, registry);
  const selections = {
    path: "soda/charge",
    slot: "siphon",
    from: "soda/chill",
    assignments: [{ batch: 1, row: 0, unit: 0 }],
  };
  const view = cookBatches(exp, library, {
    equipment: kitchen,
    kitchenRevision: revision,
    batchBindings: { revision, operations: [selections] },
  });
  expect(view.operations).toMatchObject([
    {
      ...selections,
      sources: [{ from: "soda/chill", amount: null }],
      items: [{ row: 0, unit: 0, name: "Whipping siphon" }],
      issues: [expect.stringContaining("single scaled input draw")],
    },
  ]);
  expect(view.operations[0]).not.toHaveProperty("plan");
});

test("progressive steps report their own gaps even though both consume the same per-batch input", () => {
  const child = recipe.implementation;
  const lib = buildLibrary([
    Bundle.parse({
      format: FORMAT,
      products: [
        {
          id: stock,
          name: "Stock",
          slug: "test-stock",
          state: { thickness: { values: ["thin", "thick"], progressive: true } },
        },
        { id: liner, name: "Liner", slug: "test-liner" },
      ],
      implementations: [
        {
          ...child,
          produces: [{ port: "out", product: stock, state: { thickness: "$thickness" } }],
          params: { ...child.params, thickness: { kind: "state", of: stock + ".thickness", default: "thick" } },
          outputs: { out: { from: "pack" } },
          nodes: child.nodes
            .filter((n) => n.id !== "packing")
            .map((n) => (n.kind === "op" ? { ...n, text: "Pack until {thickness}." } : n)),
        },
        {
          id: "pair",
          params: {},
          produces: child.produces,
          outputs: { out: { from: "serve" } },
          nodes: [
            ...["thin", "thick"].map((id) => ({
              id,
              kind: "use",
              product: stock,
              state: { thickness: id },
              qty: "1 L",
              measured: "after",
              select: { implementation: child.id },
            })),
            {
              id: "serve",
              kind: "op",
              technique: localReferenceId("t", "serve"),
              in: ["thin", "thick"],
              text: "Serve.",
            },
          ],
        },
      ],
    }),
  ]);
  const exp = expand(lib, "pair");
  const path = "batch:portion/pack";
  const early = path + "@thin";
  const selection = { path, slot: "vessel", from: early, assignments: [] };
  const view = cookBatches(exp, lib, { batchBindings: { revision, operations: [selection] } });
  expect(view.operations.find((op) => op.path === early)?.issues).toEqual([expect.stringContaining("explicit item")]);
  expect(view.operations.find((op) => op.path === path)?.issues).toEqual([
    expect.stringContaining("single scaled input draw"),
  ]);
});

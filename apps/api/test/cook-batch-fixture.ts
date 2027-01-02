import { schema, withNamespace } from "@honestonions/db";
import type { TestDatabase } from "@honestonions/db/testing";
import { FORMAT, Product, Version, localReferenceId } from "@honestonions/recipe-schema";
import { expect } from "vitest";
import { registry } from "../src/references.ts";
import { groceryHouseholds } from "./grocery-fixture.ts";

export const stock = localReferenceId("p", "test-stock");
export const liner = localReferenceId("p", "test-liner");
export const equipment = (name: string) => registry.byName.get(name)!.id;
export const recipe = Version.parse({
  format: FORMAT,
  parents: [],
  lock: {},
  implementation: {
    id: "portion",
    produces: [{ port: "out", product: stock }],
    params: { volume: { kind: "scale", default: "1 L" } },
    equipment: { vessel: { type: equipment("pot") } },
    nodes: [
      { kind: "input", id: "stock", product: stock, qty: "1 L" },
      { kind: "input", id: "liner", product: liner, qty: "1 {liner}", scaling: "fixed", per_batch: "vessel" },
      {
        kind: "op",
        id: "pack",
        technique: localReferenceId("t", "pack"),

        in: ["stock", "liner"],
        uses: ["vessel"],
        text: "Pack {stock} using {liner}.",
      },
      {
        id: "packing",
        kind: "choice",
        default: "omit",
        options: { include: { inline: ["liner", "pack"], result: "pack" }, omit: { inline: [], result: "stock" } },
      },
    ],
    outputs: { out: { from: "packing" } },
  },
});
export const snapshot = {
  format: FORMAT,
  id: "private",
  name: "Private inventory",
  items: [
    { type: equipment("oven") },
    { type: equipment("dutch-oven"), count: 2, holds: 4, attributes: { nominal: "1 L", note: "private note" } },
  ],
};
export const selection = { path: "pack", slot: "vessel", from: "stock" };
export const first = { batch: 1, row: 1, unit: 0, usableCapacity: "1 L" };
export const assignments = [first, { ...first, batch: 2, unit: 1, usableCapacity: "1000 mL" }, { ...first, batch: 3 }];
export const changes = (expected: string | null, rows: unknown = assignments) => ({
  expected,
  operations: [{ ...selection, assignments: rows }],
});
export const serveBy = "2026-12-25T18:00:00.000Z";

export async function batchHouseholds(database: TestDatabase) {
  const household = await groceryHouseholds(database);
  const { db, mine, store, send } = household;
  await withNamespace(db, mine.id, async (tx) => {
    for (const product of [
      { id: stock, name: "Stock", slug: "test-stock" },
      { id: liner, name: "Liner", slug: "test-liner" },
    ])
      await tx.insert(schema.products).values({ namespaceId: mine.id, id: product.id, body: Product.parse(product) });
  });
  await store("portion", recipe);
  const start = async (pack = "include", volume = "21/10 L") => {
    const res = await send("POST", "/cooks", {
      ref: "portion",
      serveBy,
      params: { volume },
      choose: { packing: pack },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const confirm = async (expected: string | null = null) => {
    const res = await send("PUT", "/household/kitchen", {
      expected,
      snapshot: expected ? { ...snapshot, items: [] } : snapshot,
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { revision: string }).revision;
  };
  return { ...household, start, confirm };
}

export async function checked(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  return (await res.json()) as { revision: string | null; operations: unknown[] };
}

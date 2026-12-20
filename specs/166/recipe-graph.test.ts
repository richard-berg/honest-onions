// Target: apps/api/test/recipe-graph.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, expand, productName, wrapLibrary } from "@honestonions/engines/core";
import { stepText } from "@honestonions/engines/render";
import { Bundle, DRAFT_FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { loadRecipe } from "../src/recipes.ts";

const ORIGIN = "http://localhost";
const PIE = "apple-pie-pecan-bourbon-caramel";
const DOUGH = "pie-dough-easy";

const pies = Bundle.parse(
  JSON.parse(readFileSync(new URL("../../../fixtures/recipes/pie-dough.json", import.meta.url), "utf8")),
);
const wrapped = wrapLibrary(buildLibrary([pies])).versions;
const versionOf = (id: string) => {
  const found = wrapped.get(id);
  if (found === undefined) throw new Error(`no fixture Version of ${id}`);
  return found;
};

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

const toast = Version.parse({
  format: DRAFT_FORMAT,
  implementation: {
    id: "toast-l0",
    name: "Toast",
    maturity: "L0",
    raw_ingredients: ["2 slices bread"],
    produces: [{ port: "out", product: "toast" }],
    params: {},
    nodes: [{ id: "step-1", kind: "op", technique: "step", text: "Toast the bread." }],
    outputs: { out: { from: "step-1" } },
  },
  parents: [],
  lock: {},
});

interface Graph {
  nodes: { path: string; kind: string; label: string; group: { path: string; name: string } | null }[];
  edges: { from: string; to: string }[];
}

/** A fresh database where one household holds the apple pie, its dough, and their Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const household = await createHousehold(database.db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(database.db, { expiresAt, householdId: household, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  expect(signUp.status).toBe(200);
  const session = signUp.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    expect(await putVersion(database.db, household, id, version)).toEqual({ ok: true, id });
    expect(await moveRef(database.db, household, { name: ref, expected: null, target: id })).toMatchObject({
      ok: true,
    });
    return id;
  };
  await withNamespace(database.db, household, async (tx) => {
    for (const product of pies.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: household, id: product.id, body: product });
  });
  await store("pie-dough", versionOf(DOUGH).version);
  const pieId = await store("apple-pie", versionOf(PIE).version);
  const view = async (ref: string) => {
    const res = await app.request(`/api/v1/recipes/${ref}/view`, { headers: { Cookie: session, Origin: ORIGIN } });
    expect(res.status).toBe(200);
    return (await res.json()) as { graph: Graph | null };
  };
  const loaded = await loadRecipe(database.db, household, pieId);
  if (loaded === undefined) throw new Error("no recipe");
  const expansion = expand(loaded.library, loaded.root, {});
  return { store, view, library: loaded.library, expansion };
}

describe("a recipe's view as a graph", () => {
  test("has one node for each expanded node, in the expansion's order", async () => {
    const { view, expansion } = await setup();
    const { graph } = await view("apple-pie");
    expect(graph?.nodes.map((node) => [node.path, node.kind])).toEqual(
      expansion.nodes.map((node) => [node.path, node.node.kind]),
    );
  });

  test("labels a step with its words and an ingredient with its name", async () => {
    const { view, library, expansion } = await setup();
    const { graph } = await view("apple-pie");
    const slice = expansion.nodes.find((node) => node.path === "slice");
    if (slice === undefined) throw new Error("no slice step");
    expect(graph?.nodes.find((node) => node.path === "slice")?.label).toBe(stepText(slice, expansion, library));
    expect(graph?.nodes.find((node) => node.path === "apples")?.label).toBe(productName(library, "apples-baking"));
  });

  test("groups a sub-recipe's nodes under its name, and leaves the recipe's own ungrouped", async () => {
    const { view, library } = await setup();
    const { graph } = await view("apple-pie");
    const name = library.implementations.get(DOUGH)?.name;
    expect(graph?.nodes.find((node) => node.path === "dough/chill")?.group).toEqual({ path: "dough", name });
    expect(graph?.nodes.find((node) => node.path === "roll")?.group).toBeNull();
  });

  test("has an edge for each draw between two of its nodes", async () => {
    const { view } = await setup();
    const { graph } = await view("apple-pie");
    expect(graph?.edges).toContainEqual({ from: "peel", to: "slice" });
    expect(graph?.edges).toContainEqual({ from: "dough/chill", to: "roll" });
    const paths = new Set(graph?.nodes.map((node) => node.path));
    for (const edge of graph?.edges ?? []) {
      expect(paths.has(edge.from)).toBe(true);
      expect(paths.has(edge.to)).toBe(true);
    }
    const keys = graph?.edges.map((edge) => `${edge.from} ${edge.to}`) ?? [];
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("is null for an L0 recipe", async () => {
    const { store, view } = await setup();
    await store("toast", toast);
    expect((await view("toast")).graph).toBeNull();
  });
});

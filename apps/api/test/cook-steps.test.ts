// Target: apps/api/test/cook-steps.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, expand, productName, wrapLibrary } from "@honestonions/engines/core";
import { renderExpansion } from "@honestonions/engines/render";
import { Bundle, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { loadRecipe } from "../src/recipes.ts";

const ORIGIN = "http://localhost";
const SERVE_BY = "2026-12-25T18:00:00.000Z";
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

interface Step {
  node: string;
  text: string;
  ingredients: { name: string; amount: string | null }[];
  recipe: string | null;
}

interface Cook {
  timeline: { tasks: { node: string; inferred?: true }[] };
  steps: Step[];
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
  /** Starts a Cook of `ref` and reads it back. */
  const cook = async (ref: string) => {
    const headers = { Cookie: session, Origin: ORIGIN, "Content-Type": "application/json" };
    const started = await app.request("/api/v1/cooks", {
      method: "POST",
      headers,
      body: JSON.stringify({ ref, serveBy: SERVE_BY }),
    });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };
    const res = await app.request(`/api/v1/cooks/${id}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as Cook;
  };
  /** The apple pie as the engines see it, for expected words. */
  const expanded = async () => {
    const loaded = await loadRecipe(database.db, household, pieId);
    if (loaded === undefined) throw new Error("no recipe");
    return { library: loaded.library, expansion: expand(loaded.library, loaded.root, {}) };
  };
  return { store, cook, expanded };
}

const stepAt = (cook: Cook, node: string) => {
  const found = cook.steps.find((step) => step.node === node);
  if (found === undefined) throw new Error(`no step ${node}`);
  return found;
};

describe("a cook's steps", () => {
  test("has one step for each timeline task, in the timeline's order", async () => {
    const { cook } = await setup();
    const pie = await cook("apple-pie");
    expect(pie.steps.map((step) => step.node)).toEqual(pie.timeline.tasks.map((task) => task.node));
    expect(pie.steps.length).toBeGreaterThan(0);
  });

  test("words each step as the expanded recipe does, with amounts at the cook's scale", async () => {
    const { cook, expanded } = await setup();
    const pie = await cook("apple-pie");
    const { library, expansion } = await expanded();
    const rendered = renderExpansion(expansion, library);
    // The scheduler words its own moves and washes, so only the recipe's steps are in the rendering.
    const inferred = new Set(pie.timeline.tasks.filter((task) => task.inferred).map((task) => task.node));
    for (const step of pie.steps.filter((each) => !inferred.has(each.node))) {
      expect(step.text).not.toContain("{");
      expect(rendered).toContain(step.text);
    }
    expect(stepAt(pie, "peel").text).toMatch(/^Peel 3½ lb /);
    expect(stepAt(pie, "slice").text).toBe("Core the apples and cut them into 1/4-inch slices.");
  });

  test("lists what a step takes from the pantry, and nothing that an earlier step made", async () => {
    const { cook, expanded } = await setup();
    const pie = await cook("apple-pie");
    const { library } = await expanded();
    const name = (product: string) => productName(library, product);
    expect(stepAt(pie, "peel").ingredients).toEqual([{ name: name("apples-baking"), amount: "3½ lb" }]);
    expect(stepAt(pie, "acidulate").ingredients).toEqual([{ name: name("lemon-juice"), amount: "4 fl oz" }]);
    expect(stepAt(pie, "slice").ingredients).toEqual([]);
    // Flour for dusting has no amount.
    expect(stepAt(pie, "roll").ingredients).toEqual([{ name: name("flour-all-purpose"), amount: null }]);
  });

  test("gives a split input its share at each step, and names the sub-recipe the step belongs to", async () => {
    const { cook, expanded } = await setup();
    const pie = await cook("apple-pie");
    const { library } = await expanded();
    const flour = productName(library, "flour-all-purpose");
    expect(stepAt(pie, "dough/base").ingredients[0]).toEqual({ name: flour, amount: "about ⅞ cup" });
    expect(stepAt(pie, "dough/break_up").ingredients).toEqual([{ name: flour, amount: "the rest" }]);
    expect(stepAt(pie, "dough/base").recipe).toBe("Easy pie dough (food processor)");
    expect(stepAt(pie, "peel").recipe).toBeNull();
  });

  test("words a preheat the scheduler added", async () => {
    const { store, cook } = await setup();
    await store(
      "roast",
      Version.parse({
        format: FORMAT,
        implementation: {
          id: "roast",
          name: "Roast",
          produces: [{ port: "out", product: "water" }],
          params: {},
          equipment: { oven: { type: "oven" } },
          nodes: [
            {
              id: "bake",
              kind: "op",
              technique: "bake",
              text: "Bake.",
              uses: ["oven"],
              settings: { oven: "350 [degF]" },
              time: { attention: "passive", duration: "30 min" },
            },
          ],
          outputs: { out: { from: "bake" } },
        },
        parents: [],
        lock: {},
      }),
    );
    const roast = await cook("roast");
    expect(roast.timeline.tasks.filter((task) => task.inferred)).toHaveLength(1);
    expect(stepAt(roast, "preheat@oven")).toEqual({
      node: "preheat@oven",
      text: "Set the oven to 350 °F.",
      ingredients: [],
      recipe: null,
    });
  });

  test("gives an L0 recipe its steps in the order written", async () => {
    const { store, cook } = await setup();
    await store(
      "toast",
      Version.parse({
        format: FORMAT,
        implementation: {
          id: "toast-l0",
          name: "Toast",
          maturity: "L0",
          raw_ingredients: ["2 slices bread"],
          produces: [{ port: "out", product: "toast" }],
          params: {},
          nodes: [
            { id: "step-1", kind: "op", technique: "step", text: "Toast the bread." },
            { id: "step-2", kind: "op", technique: "step", text: "Butter it.", after: ["step-1"] },
          ],
          outputs: { out: { from: "step-2" } },
        },
        parents: [],
        lock: {},
      }),
    );
    expect((await cook("toast")).steps).toEqual([
      { node: "step-1", text: "Toast the bread.", ingredients: [], recipe: null },
      { node: "step-2", text: "Butter it.", ingredients: [], recipe: null },
    ]);
  });
});

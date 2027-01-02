// Target: apps/api/test/recipe-view.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, wrapLibrary } from "@honestonions/engines/core";
import { localReferenceId, Bundle, FORMAT, Version, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { moveRef, putVersion } from "../src/objects.ts";
import { openApiDocument } from "../src/openapi.ts";
import { loadRecipe } from "../src/recipes.ts";

const ORIGIN = "http://localhost";
const PROBLEMS = "https://honestonions.org/problems/";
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

/** A fresh database where the first of two households holds the apple pie, its dough, and their Products. */
async function setup() {
  const database = await server.freshDatabase();
  const auth = createAuth({ db: database.db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db: database.db });
  const owner = async (name: string) => {
    const id = await createHousehold(database.db, name);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const invite = await createInvite(database.db, { expiresAt, householdId: id, role: "owner" });
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: "correct horse battery", invite }),
    });
    expect(res.status).toBe(200);
    const session = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { id, session };
  };
  const mine = await owner("mine");
  const theirs = await owner("theirs");
  const store = async (ref: string, version: Version) => {
    const id = versionId(version);
    expect(await putVersion(database.db, mine.id, id, version)).toEqual({ ok: true, id });
    expect(await moveRef(database.db, mine.id, { name: ref, expected: null, target: id })).toMatchObject({ ok: true });
    return id;
  };
  await withNamespace(database.db, mine.id, async (tx) => {
    for (const product of pies.products ?? [])
      await tx.insert(schema.products).values({ namespaceId: mine.id, id: product.id, body: product });
  });
  const doughId = await store("pie-dough", versionOf(DOUGH).version);
  const pieId = await store("apple-pie", versionOf(PIE).version);
  const view = (query = "", ref = "apple-pie", session = mine.session) =>
    app.request(`/api/v1/recipes/${ref}/view${query}`, { headers: { Cookie: session } });
  return { app, database, mine, theirs, store, view, doughId, pieId };
}

interface View {
  ref: string;
  target: string;
  title: string;
  maturity: string | null;
  params: { name: string; kind: string; default: string; value: string }[];
  choices: { path: string; options: string[]; option: string; by: string }[];
  card: string;
  expanded: string | null;
  equipment?: string[][];
  shopping: { product: string; name: string; totals: string[]; unquantified: string[] }[];
  issues: string[];
}

const viewOf = async (res: Response): Promise<View> => {
  expect(res.status).toBe(200);
  return (await res.json()) as View;
};

async function problemOf(res: Response, status: number, slug: string) {
  expect(res.status).toBe(status);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ type: `${PROBLEMS}${slug}` });
  return body;
}

describe("loadRecipe", () => {
  test("loads a Version with its locked sub-recipes and the household's Products", async () => {
    const { database, mine, pieId } = await setup();
    const loaded = await loadRecipe(database.db, mine.id, pieId);
    expect(loaded?.root).toBe(PIE);
    expect(loaded?.version.implementation.id).toBe(PIE);
    expect([...(loaded?.library.implementations.keys() ?? [])].sort()).toEqual([PIE, DOUGH].sort());
    expect(loaded?.library.products.get(localReferenceId("p", "pie-dough"))).toBeDefined();
  });

  test("takes a sub-recipe's locked Version, not the head of its ref", async () => {
    const { database, mine, pieId, doughId } = await setup();
    const dough = versionOf(DOUGH).version;
    const next = Version.parse({
      ...dough,
      implementation: { ...dough.implementation, name: "A newer dough" },
      parents: [doughId],
    });
    const nextId = versionId(next);
    await putVersion(database.db, mine.id, nextId, next);
    await moveRef(database.db, mine.id, { name: "pie-dough", expected: doughId, target: nextId });
    const loaded = await loadRecipe(database.db, mine.id, pieId);
    expect(loaded?.library.implementations.get(DOUGH)?.name).toBe(dough.implementation.name);
  });

  test("is undefined for a Version the household doesn't hold", async () => {
    const { database, theirs, pieId } = await setup();
    expect(await loadRecipe(database.db, theirs.id, pieId)).toBeUndefined();
  });

  test("reports a locked Version the household doesn't hold", async () => {
    const { database, mine } = await setup();
    const pie = versionOf(PIE).version;
    const missing = `sha-256:${"0".repeat(64)}`;
    const orphan = Version.parse({ ...pie, lock: { dough: missing } });
    const id = versionId(orphan);
    await putVersion(database.db, mine.id, id, orphan);
    const loaded = await loadRecipe(database.db, mine.id, id);
    expect(loaded?.issues).toContainEqual(expect.stringContaining(`locked to unknown Version ${missing}`));
  });
});

describe("the recipe view", () => {
  test("shows the card, the expansion, the params, the choices, and the shopping list", async () => {
    const { view, pieId } = await setup();
    const body = await viewOf(await view());
    expect(body).toMatchObject({
      ref: "apple-pie",
      target: pieId,
      title: versionOf(PIE).version.implementation.name,
      maturity: versionOf(PIE).version.implementation.maturity ?? null,
      params: [{ name: "pies", kind: "scale", default: "1 {pie}", value: "1 {pie}" }],
      choices: [{ path: "syrup", options: ["maple", "sorghum"], option: "maple", by: "default" }],
      issues: [],
    });
    // The pie uses an oven. Its pinned dough uses the processor several times.
    const equipment = body.equipment ?? [];
    expect(equipment).toContainEqual([localReferenceId("e", "oven")]);
    expect(equipment.filter((types) => types.includes(localReferenceId("e", "food-processor")))).toHaveLength(1);
    expect(body.card).toContain(PIE);
    expect(body.expanded).toContain("expanded (scale ×1)");
    expect(body.shopping.length).toBeGreaterThan(0);
    expect(body.shopping.map((line) => line.product)).toContain(localReferenceId("p", "butter-unsalted"));
  });

  test("scales to a param and takes the cook's choice", async () => {
    const { view } = await setup();
    const one = await viewOf(await view());
    const query = `?param=${encodeURIComponent("pies=2 {pie}")}&choose=${encodeURIComponent("syrup=sorghum")}`;
    const two = await viewOf(await view(query));
    expect(two.expanded).toContain("expanded (scale ×2)");
    expect(two.params).toEqual([{ name: "pies", kind: "scale", default: "1 {pie}", value: "2 {pie}" }]);
    expect(two.choices).toEqual([{ path: "syrup", options: ["maple", "sorghum"], option: "sorghum", by: "cook" }]);
    const butter = (body: View) =>
      body.shopping.find((line) => line.product === localReferenceId("p", "butter-unsalted"))?.totals;
    expect(butter(two)).not.toEqual(butter(one));
    // The card is the recipe as written, at any scale.
    expect(two.card).toBe(one.card);
  });

  test("the pots de crème garnish offers both toppings, with independent names", async () => {
    const { view, store, database, mine } = await setup();
    const cream = Bundle.parse(
      JSON.parse(readFileSync(new URL("../../../fixtures/recipes/whipped-cream.json", import.meta.url), "utf8")),
    );
    const staples = Bundle.parse(
      JSON.parse(readFileSync(new URL("../../../fixtures/recipes/staples.json", import.meta.url), "utf8")),
    );
    const lib = buildLibrary([cream, staples]);
    const versions = wrapLibrary(lib).versions;
    await withNamespace(database.db, mine.id, async (tx) => {
      await tx
        .insert(schema.products)
        .values([...lib.products.values()].map((product) => ({ namespaceId: mine.id, id: product.id, body: product })));
    });
    const ref = "chocolate-pots-de-creme";
    await store("pourable", versions.get("whipped-cream-pourable")!.version);
    await store("cream", versions.get("whipped-cream-electric-mixer")!.version);
    await store(ref, versions.get(ref)!.version);
    for (const [pick, option, product] of [
      ["", "omit", undefined],
      ["cocoa", "cocoa", "cocoa powder"],
      ["shavings", "shavings", "chocolate shavings"],
    ] as const) {
      const result = await viewOf(await view(pick ? "?choose=garnish%3D" + pick : "", ref));
      expect(result.issues).toEqual([]);
      expect(result.choices.filter((c) => c.path === "garnish")).toEqual([
        {
          path: "garnish",
          options: ["omit", "cocoa", "shavings"],
          option,
          by: pick ? "cook" : "default",
        },
      ]);
      const toppings = result.shopping
        .map((line) => line.name)
        .filter((name) => name === "cocoa powder" || name === "chocolate shavings");
      expect(toppings).toEqual(product ? [product] : []);
    }
  });

  test.each([
    ["include", "include"],
    ["vanilla", "vanilla"],
    ["include", "chocolate"],
  ] as const)(
    "an optional choice offering %s and defaulting to %s has one prompt per use when the batch splits and rejoins",
    async (flavor, defaultFlavor) => {
      const { app, mine, view, store } = await setup();
      const dough = localReferenceId("p", "pie-dough");
      const sugar = localReferenceId("p", "sugar-toasted");
      const mix = localReferenceId("t", "mix");
      const child = await store(
        "crust",
        Version.parse({
          format: FORMAT,
          parents: [],
          lock: {},
          implementation: {
            id: "crust",
            params: { count: { kind: "scale", default: "1 {crust}" } },
            produces: [{ port: "out", product: dough }],
            nodes: [
              { id: "base", kind: "input", product: dough, qty: "100 g" },
              {
                id: "flavor",
                kind: "choice",
                default: defaultFlavor,
                options: {
                  omit: { inline: [], result: { absent: true } },
                  [flavor]: { product: sugar, qty: "1 g" },
                  chocolate: { product: sugar, qty: "5 g" },
                },
              },
              {
                id: "mix",
                kind: "op",
                technique: mix,
                in: ["base", { from: "flavor", accepts_absence: true, interject: { at: "30 s" } }],
                text: "Add {flavor}.",
                time: { attention: "passive", duration: "2 min" },
              },
            ],
            outputs: { out: { from: "mix" } },
          },
        }),
      );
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
          format: FORMAT,
          parents: [],
          lock: { bottom: child, top: child },
          implementation: {
            id: ref,
            params: {},
            produces: [{ port: "out", product: localReferenceId("p", "apple-pie") }],
            nodes: [
              { ...use, id: "bottom", choose: { flavor } },
              { ...use, id: "top" },
              { id: "assemble", kind: "op", technique: mix, in: ["bottom", "top"], text: "Assemble." },
            ],
            outputs: { out: { from: "assemble" } },
          },
        }),
      );
      for (const top of [flavor, "omit", flavor]) {
        const query = new URLSearchParams({ choose: "top/flavor=" + top });
        const result = await viewOf(await view("?" + query.toString(), ref));
        expect(result.issues).toEqual([]);
        expect(result.choices.filter((c) => c.path.endsWith("/flavor"))).toMatchObject([
          {
            path: "bottom/flavor",
            options: ["omit", flavor, "chocolate"],
            option: flavor,
            by: "parent",
          },
          {
            path: "top/flavor",
            options: ["omit", flavor, "chocolate"],
            option: top === "omit" ? "omit" : flavor,
            by: "cook",
          },
        ]);
        expect(result.choices.some((c) => c.path === "batch:crust")).toBe(top === flavor);
        expect(result.shopping.find((line) => line.product === sugar)?.totals).toEqual([
          top === flavor ? "2 g" : "1 g",
        ]);
      }
      const distinct = await viewOf(await view("?choose=top%2Fflavor%3Dchocolate", ref));
      expect(distinct.issues).toEqual([]);
      expect(distinct.shopping.find((line) => line.product === sugar)?.totals).toEqual(["6 g"]);
      expect(distinct.choices.filter((c) => c.path.endsWith("/flavor"))).toMatchObject([
        { path: "bottom/flavor", option: flavor },
        { path: "top/flavor", option: "chocolate", by: "cook" },
      ]);
      const headers = { Cookie: mine.session, Origin: ORIGIN, "Content-Type": "application/json" };
      const post = (path: string, body: unknown) =>
        app.request("/api/v1/" + path, { method: "POST", headers, body: JSON.stringify(body) });
      const started = await post("cooks", {
        ref,
        choose: { "top/flavor": flavor },
        serveBy: "2030-01-01T18:00:00Z",
      });
      expect(started.status).toBe(201);
      const { id: cook } = (await started.json()) as { id: string };
      const opened = await app.request("/api/v1/cooks/" + cook, { headers });
      expect(opened.status).toBe(200);
      expect(await opened.json()).toMatchObject({
        choose: { "top/flavor": flavor },
        steps: expect.arrayContaining([
          expect.objectContaining({
            node: "batch:crust/mix",
            text: "Add 2 g toasted sugar.",
            additions: [{ from: "batch:crust/flavor", name: "toasted sugar", amount: "2 g" }],
          }),
        ]),
      });
      expect((await post("grocery/from-cook", { cook })).status).toBe(201);
      const groceries = await app.request("/api/v1/grocery", { headers });
      expect(groceries.status).toBe(200);
      expect(await groceries.json()).toMatchObject({
        items: expect.arrayContaining([expect.objectContaining({ product: sugar, totals: ["2 g"] })]),
      });
    },
  );

  test("an unknown option is an issue, not a failure", async () => {
    const { view } = await setup();
    const body = await viewOf(await view(`?choose=${encodeURIComponent("syrup=honey")}`));
    expect(body.issues).toContain("syrup: unknown option honey");
  });

  test.each([
    ["param", "pies=banana"],
    ["param", "pies=2/4"],
    ["param", "pies"],
    ["param", "nope=1"],
    ["choose", "syrup"],
  ])("refuses ?%s=%s", async (key, value) => {
    const { view } = await setup();
    const body = await problemOf(await view(`?${key}=${encodeURIComponent(value)}`), 422, "validation-failed");
    expect(body).toMatchObject({ errors: [{ pointer: `/query/${key}`, code: "custom" }] });
  });

  test("an L0 recipe shows its raw lines and nothing expanded", async () => {
    const { view, store } = await setup();
    const raw = Version.parse({
      format: FORMAT,
      implementation: {
        id: "toast-l0",
        name: "Toast",
        maturity: "L0",
        raw_ingredients: ["2 slices bread"],
        produces: [{ port: "out", product: localReferenceId("p", "toast") }],
        params: {},
        nodes: [{ id: "step-1", kind: "op", technique: localReferenceId("t", "step"), text: "Toast the bread." }],
        outputs: { out: { from: "step-1" } },
      },
      parents: [],
      lock: {},
    });
    await store("toast", raw);
    const body = await viewOf(await view("", "toast"));
    expect(body.maturity).toBe("L0");
    expect(body.card).toContain("2 slices bread");
    expect(body.expanded).toBeNull();
    expect(body.shopping).toEqual([]);
    expect(body.choices).toEqual([]);
  });

  test("another household's recipe, and a ref nobody holds, are not found", async () => {
    const { view, theirs } = await setup();
    await problemOf(await view("", "apple-pie", theirs.session), 404, "not-found");
    await problemOf(await view("", "no-such-recipe"), 404, "not-found");
  });

  test("needs a session", async () => {
    const { view } = await setup();
    await problemOf(await view("", "apple-pie", ""), 401, "unauthorized");
  });

  test("is in the OpenAPI document", async () => {
    const { app } = await setup();
    const paths = openApiDocument(app).paths ?? {};
    expect(paths["/api/v1/recipes/{ref}/view"]?.get?.operationId).toBe("viewRecipe");
  });
});

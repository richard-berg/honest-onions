// Target: apps/api/test/draft-check.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { buildLibrary, wrapLibrary } from "@honestonions/engines/core";
import { localReferenceId, Bundle, Version, versionId } from "@honestonions/recipe-schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { createHousehold } from "../src/household.ts";
import { getRef, moveRef, putVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";
const DOUGH = "pie-dough-easy";

const pies = Bundle.parse(
  JSON.parse(readFileSync(new URL("../../../fixtures/recipes/pie-dough.json", import.meta.url), "utf8")),
);
const dough = wrapLibrary(buildLibrary([pies])).versions.get(DOUGH)?.version;

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A fresh database where the first of two households holds the easy pie dough and the pie Products. */
async function setup() {
  if (dough === undefined) throw new Error("no fixture Version of the dough");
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
  await withNamespace(database.db, mine.id, async (tx) => {
    const spelt = {
      id: localReferenceId("p", "flour-spelt"),
      slug: "flour-spelt",
      name: "spelt flour",
      aliases: ["Dinkel meal"],
    };
    for (const product of [...(pies.products ?? []), spelt])
      await tx.insert(schema.products).values({ namespaceId: mine.id, id: product.id, body: product });
  });
  const headId = versionId(dough);
  await putVersion(database.db, mine.id, headId, dough);
  await moveRef(database.db, mine.id, { name: "pie-dough", expected: null, target: headId });

  const check = (body: unknown, session = mine.session, ref = "pie-dough") =>
    app.request(`/api/v1/recipes/${ref}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: session, Origin: ORIGIN },
      body: JSON.stringify(body),
    });
  const search = (query: string, session = mine.session) =>
    app.request(`/api/v1/products${query}`, { headers: { Cookie: session } });
  /** The stored dough, edited by `change`, as a draft whose parent is the head. */
  const draft = (change: (json: string) => string = (json) => json): Version =>
    Version.parse({ ...(JSON.parse(change(JSON.stringify(dough))) as object), parents: [headId] });
  return { app, database, mine, theirs, check, search, draft, headId };
}

interface Checked {
  productNames: Record<string, string>;
  issues: string[];
  findings: { rule: string; severity: string; at: string; message: string }[];
}

const checkedOf = async (res: Response): Promise<Checked> => {
  expect(res.status).toBe(200);
  return (await res.json()) as Checked;
};

describe("checking a draft", () => {
  test("compares a trial merge against its receiving head only", async () => {
    const { check, draft, headId } = await setup();
    const trial = draft();
    trial.parents = [headId, "sha-256:" + "a".repeat(64)];
    expect(await checkedOf(await check(trial))).toMatchObject({
      comparison: { compatibility: { compatibility: "compatible" }, uses: [] },
    });
    trial.parents.reverse();
    expect(await checkedOf(await check(trial))).not.toHaveProperty("comparison");
  });
  test("an unchanged draft has no issues", async () => {
    const { check, draft } = await setup();
    expect((await checkedOf(await check(draft()))).issues).toEqual([]);
  });

  test("a draft check gives the editor names only for the ingredients in the draft", async () => {
    const { check, draft } = await setup();
    const version = draft();
    const ingredient = version.implementation.nodes.find((node) => node.kind === "input");
    if (!ingredient) throw new Error("missing input");
    ingredient.product = localReferenceId("p", "flour-spelt");
    const { productNames } = await checkedOf(await check(version));
    expect(productNames[ingredient.product]).toBe("spelt flour");
    expect(productNames[localReferenceId("p", "apple-pie")]).toBeUndefined();
  });

  test("names only a choice's default Product, scoped to the household that holds the recipe", async () => {
    const { check, draft, database, theirs } = await setup();
    const version = draft();
    const spelt = localReferenceId("p", "flour-spelt");
    const other = localReferenceId("p", "apple-pie");
    version.implementation.nodes.push({
      id: "topping",
      kind: "choice",
      default: "dust",
      options: { dust: { product: spelt, qty: "2 g" }, other: { product: other, qty: "1" } },
    });
    const { productNames } = await checkedOf(await check(version));
    expect(productNames[spelt]).toBe("spelt flour");
    expect(productNames[other]).toBeUndefined();

    // The second household holds the same recipe and has no Product rows of its own.
    const target = versionId(version);
    await putVersion(database.db, theirs.id, target, version);
    await moveRef(database.db, theirs.id, { name: "pie-dough", expected: null, target });
    expect((await checkedOf(await check(version, theirs.session))).productNames).toEqual({});
  });

  test("reports a recipe lint finding, without storing the draft or moving the ref", async () => {
    const { check, draft, database, mine, headId } = await setup();
    const edited = draft((json) => json.replace('"qty":"5/3 [cup_us]"', '"qty":"3 [cup_us]"'));
    const body = await checkedOf(await check(edited));
    expect(body.findings).toContainEqual(
      expect.objectContaining({ rule: "split-overdraw", severity: "warning", at: expect.stringContaining("flour") }),
    );
    expect((await getRef(database.db, mine.id, "pie-dough"))?.target).toBe(headId);
    const stored = await withNamespace(database.db, mine.id, (tx) =>
      tx.select({ id: schema.objects.id }).from(schema.objects),
    );
    expect(stored.map((row) => row.id)).toEqual([headId]);
  });

  test("reports a step that draws from a node that isn't there", async () => {
    const { check, draft } = await setup();
    const edited = draft((json) => json.replace('"sugar","salt"', '"nope","salt"'));
    expect((await checkedOf(await check(edited))).issues).toContainEqual(expect.stringContaining("nope"));
  });

  test("refuses a draft with a quantity the grammar doesn't allow", async () => {
    const { check, draft } = await setup();
    const res = await check(JSON.parse(JSON.stringify(draft()).replace('"qty":"2 [tbs_us]"', '"qty":"2/4 [tbs_us]"')));
    expect(res.status).toBe(422);
  });

  test("another household can't check against it", async () => {
    const { check, draft, theirs } = await setup();
    expect((await check(draft(), theirs.session)).status).toBe(404);
  });
});

describe("searching Products", () => {
  const found = async (res: Response) => {
    expect(res.status).toBe(200);
    return ((await res.json()) as { products: { id: string; name: string }[] }).products;
  };

  test("matches a name, ignoring case, in name order", async () => {
    const { search } = await setup();
    expect((await found(await search("?q=PIE"))).map((product) => product.name)).toEqual([
      "apple pie",
      "lemon chiffon pie",
      "peanut butter pie",
      "pie dough",
      "pie shell, fully baked",
    ]);
  });

  test("matches an alias, slug or opaque id", async () => {
    const { search } = await setup();
    const spelt = [{ id: localReferenceId("p", "flour-spelt"), slug: "flour-spelt", name: "spelt flour" }];
    expect(await found(await search("?q=dinkel"))).toEqual(spelt);
    expect(await found(await search("?q=dinkel&q=pie"))).toEqual(spelt);
    expect(await found(await search("?q=flour-sp"))).toEqual(spelt);
    expect(await found(await search("?q=" + localReferenceId("p", "flour-spelt")))).toEqual(spelt);
  });

  test("another household finds none of them", async () => {
    const { search, theirs } = await setup();
    expect(await found(await search("?q=pie", theirs.session))).toEqual([]);
  });
});

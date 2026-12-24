// Target: apps/api/test/conversion.test.ts
import type { Complete } from "@honestonions/conversion";
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { EXAMPLE_BUNDLE } from "../../../packages/conversion/src/example.ts";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { conversionTasks, queueConversion } from "../src/conversion.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";
import { LlmCapExceededError } from "../src/llm/llm.ts";
import { getRef, getVersion } from "../src/objects.ts";

const ORIGIN = "http://localhost";
const GOOD = JSON.stringify(EXAMPLE_BUNDLE);
const MODEL = "fake:small";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

/** A synthetic Paprika recipe, matching the pipeline's own example: three ingredients and two steps. */
const toast = {
  uid: "u1",
  name: "Garlic Toast",
  ingredients: "2 slices bread\n1 tablespoon butter, softened\n1 clove garlic, minced",
  directions: "Heat the oven to 400 F.\nMix the butter and garlic, spread on the bread, and bake until golden.",
  notes: "Invented note: good with soup.",
};

/** A model that answers with `replies` in order, then the last one again; an `Error` rejects. */
function scripted(...replies: (string | Error)[]) {
  const prompts: string[] = [];
  const asked: { namespaceId: string; model: string }[] = [];
  const complete = (namespaceId: string, model: string): Complete => {
    asked.push({ namespaceId, model });
    return (messages) => {
      prompts.push(messages.map((message) => message.content).join("\n"));
      const reply = replies[prompts.length - 1] ?? replies.at(-1) ?? "";
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({ text: reply, costUsd: 0 });
    };
  };
  return { complete, prompts, asked };
}

/** A household that has imported the toast as an L0 recipe under the ref `garlic-toast`. */
async function setup() {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const home = await createHousehold(db, "mine");
  const expiresAt = new Date(Date.now() + 3_600_000);
  const invite = await createInvite(db, { expiresAt, householdId: home, role: "owner" });
  const signUp = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "mine", email: "mine@example.com", password: "correct horse battery", invite }),
  });
  const session = signUp.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

  const form = new FormData();
  const entry = gzipSync(strToU8(JSON.stringify(toast)));
  form.set("file", new File([new Uint8Array(zipSync({ "000.paprikarecipe": entry }))], "export.paprikarecipes"));
  await app.request("/api/v1/imports", { method: "POST", headers: { Cookie: session, Origin: ORIGIN }, body: form });
  await runDueJobs(database.migratorUrl, importTasks(db));

  /** Queues a conversion of `ref`, runs the jobs, and returns its row. */
  const converted = async (model: ReturnType<typeof scripted>, ref = "garlic-toast") => {
    const { id } = await queueConversion(db, home, { ref, model: MODEL });
    await runDueJobs(database.migratorUrl, conversionTasks(db, { complete: model.complete }));
    const rows = await withNamespace(db, home, (tx) => tx.select().from(schema.conversions));
    return rows.find((row) => row.id === id);
  };
  const library = async () => {
    const res = await app.request("/api/v1/library", { headers: { Cookie: session } });
    return ((await res.json()) as { recipes: { ref: string }[] }).recipes.map((recipe) => recipe.ref);
  };
  return { database, db, home, converted, library };
}

describe("a conversion job", () => {
  test("stores the draft as an L2 Version on draft/<ref>, after the L0 head, which doesn't move", async () => {
    const { db, home, converted } = await setup();
    const before = await getRef(db, home, "garlic-toast");
    const row = await converted(scripted("{}", GOOD));

    expect(row).toMatchObject({ ref: "garlic-toast", model: MODEL, status: "done", failures: [], error: null });
    const draft = await getRef(db, home, "draft/garlic-toast");
    expect(draft?.target).toBe(row?.draft);
    const version = await getVersion(db, home, draft?.target ?? "");
    expect(version?.parents).toEqual([before?.target]);
    expect(version?.implementation).toMatchObject({
      id: "garlic-toast-l0",
      name: "Garlic Toast",
      provenance: { status: "private-source", hadPrimarySource: [{ ref: "src-garlic-toast" }] },
      maturity: "L2",
      notes: expect.arrayContaining([expect.stringContaining("good with soup")]) as unknown,
    });
    expect(version?.implementation.nodes.every((node) => node.provenance !== undefined)).toBe(true);
    expect(await getRef(db, home, "garlic-toast")).toEqual(before);
  });

  test("adds the draft's new Products and leaves the household's own", async () => {
    const { db, home, converted } = await setup();
    const own = () =>
      withNamespace(db, home, (tx) =>
        tx.select({ id: schema.products.id, body: schema.products.body }).from(schema.products),
      );
    const [imported] = await own();
    await converted(scripted("{}", GOOD));
    const after = await own();
    expect(after.map((product) => product.id).sort()).toEqual(["bread", "butter-unsalted", "garlic", "garlic-toast"]);
    expect(after.find((product) => product.id === "garlic-toast")).toEqual(imported);
  });

  test("shows the model the source's lines and the household's Products, on the row's model", async () => {
    const { home, converted } = await setup();
    const model = scripted("{}", GOOD);
    await converted(model);
    expect(model.asked).toEqual([{ namespaceId: home, model: MODEL }]);
    expect(model.prompts[0]).toContain("Title: Garlic Toast");
    expect(model.prompts[0]).toContain("3. 1 clove garlic, minced");
    expect(model.prompts[0]).toContain("1. Heat the oven to 400 F.");
    expect(model.prompts[0]).toContain("Reuse these ids where they fit: garlic-toast.");
  });

  test("records the lint warnings for the reviewer", async () => {
    const { converted } = await setup();
    const row = await converted(scripted("{}", GOOD));
    expect(Array.isArray(row?.warnings)).toBe(true);
  });

  test("the library lists the recipe and not its draft", async () => {
    const { converted, library } = await setup();
    await converted(scripted("{}", GOOD));
    expect(await library()).toEqual(["garlic-toast"]);
  });

  test("converting again moves the draft ref", async () => {
    const { db, home, converted } = await setup();
    await converted(scripted("{}", GOOD));
    const renamed = structuredClone(EXAMPLE_BUNDLE);
    for (const node of renamed.implementations[0]?.nodes ?? []) {
      if ("text" in node && node.text === "Bake until golden.") node.text = "Bake until deep golden.";
    }
    const second = await converted(scripted("{}", JSON.stringify(renamed)));
    expect(await getRef(db, home, "draft/garlic-toast")).toMatchObject({ target: second?.draft, seq: 2 });
  });

  test("replies that never pass the checks fail it, with each failure and no draft", async () => {
    const { db, home, converted } = await setup();
    const row = await converted(scripted("{}", "nope"));
    expect(row).toMatchObject({
      status: "failed",
      draft: null,
      error: "the model's replies didn't pass the checks",
    });
    expect(row?.failures.map((failure) => failure.stage)).toEqual(["build", "build", "build"]);
    expect(await getRef(db, home, "draft/garlic-toast")).toBeUndefined();
  });

  test("a spent cap fails it, saying so", async () => {
    const { converted } = await setup();
    const row = await converted(scripted(new LlmCapExceededError("spent")));
    expect(row).toMatchObject({ status: "failed", error: "the monthly LLM cap is spent", draft: null });
  });

  test("a model that answers nothing fails it with a reason the household can act on", async () => {
    const { converted } = await setup();
    const row = await converted(scripted(""));
    expect(row).toMatchObject({ status: "failed", error: "the model gave no answer; try again", draft: null });
  });

  test("a provider error fails it without keeping the error's text", async () => {
    const { converted } = await setup();
    const row = await converted(scripted(new Error("secret recipe text")));
    expect(row).toMatchObject({ status: "failed", error: "conversion failed", draft: null });
  });

  test("an unknown recipe, or one that isn't L0, fails it without asking the model", async () => {
    const { converted } = await setup();
    await converted(scripted("{}", GOOD));
    const model = scripted("{}", GOOD);
    expect(await converted(model, "nothing")).toMatchObject({ status: "failed", error: "no such recipe" });
    expect(await converted(model, "draft/garlic-toast")).toMatchObject({
      status: "failed",
      error: "not an L0 recipe",
    });
    expect(model.prompts).toEqual([]);
  });
});

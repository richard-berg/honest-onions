// Target: apps/api/test/conversion-setup.test.ts
import { runDueJobs, schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestServer } from "@honestonions/db/testing";
import { gzipSync, strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { EXAMPLE_BUNDLE } from "../../../packages/conversion/src/example.ts";
import { createApp } from "../src/app.ts";
import { createAuth, createInvite } from "../src/auth.ts";
import { queueConversion } from "../src/conversion.ts";
import { conversionFromEnv } from "../src/conversion-setup.ts";
import { createHousehold } from "../src/household.ts";
import { importTasks } from "../src/imports.ts";

const ORIGIN = "http://localhost";
const GOOD = JSON.stringify(EXAMPLE_BUNDLE);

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

const MODEL = "openrouter:test/small";
const ENV = { LLM_CONVERSION_MODEL: MODEL, LLM_MONTHLY_CAP_USD: "5", OPENROUTER_API_KEY: "test-key" };
const now = () => new Date("2027-01-15T12:00:00Z");

interface Sent {
  model: string;
  messages: { role: string; content: string }[];
  response_format?: unknown;
}

/** A stand-in for OpenRouter: "{}" for the first stage, then the pipeline's example bundle. */
function openRouter() {
  const sent: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sent.push((await new Request(input, init).json()) as Sent);
    return Response.json({
      choices: [{ message: { content: sent.length === 1 ? "{}" : GOOD } }],
      usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.002 },
    });
  };
  return { sent, fetch };
}

/** A household holding the toast as an L0 recipe, and a way to convert it with the environment's setup. */
async function setup() {
  const database = await server.freshDatabase();
  const { db } = database;
  const auth = createAuth({ db, secret: "test-secret-that-is-at-least-32-characters", baseURL: ORIGIN });
  const app = createApp({ logger: { error: () => undefined }, auth, db });
  const owner = async (name: string) => {
    const id = await createHousehold(db, name);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const invite = await createInvite(db, { expiresAt, householdId: id, role: "owner" });
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name, email: `${name}@example.com`, password: "correct horse battery", invite }),
    });
    const session = res.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    return { id, session };
  };
  const mine = await owner("mine");
  const form = new FormData();
  const entry = gzipSync(strToU8(JSON.stringify(toast)));
  form.set("file", new File([new Uint8Array(zipSync({ "000.paprikarecipe": entry }))], "export.paprikarecipes"));
  await app.request("/api/v1/imports", {
    method: "POST",
    headers: { Cookie: mine.session, Origin: ORIGIN },
    body: form,
  });
  await runDueJobs(database.migratorUrl, importTasks(db));

  const converted = async (env: Record<string, string>) => {
    const model = openRouter();
    const conversion = conversionFromEnv(env, { db, now, fetch: model.fetch });
    if (conversion === undefined) throw new Error("no conversion was set up");
    await queueConversion(db, mine.id, { ref: "garlic-toast", model: conversion.model });
    await runDueJobs(database.migratorUrl, conversion.tasks);
    const [row] = await withNamespace(db, mine.id, (tx) => tx.select().from(schema.conversions));
    const calls = await withNamespace(db, mine.id, (tx) => tx.select().from(schema.llmCalls));
    return { row, calls, sent: model.sent };
  };
  return { db, converted };
}

describe("the conversion setup from the environment", () => {
  test("converts on the named model, with the system prompt apart and the spend logged", async () => {
    const { converted } = await setup();
    const { row, calls, sent } = await converted(ENV);

    expect(row).toMatchObject({ status: "done", model: MODEL, error: null });
    expect(sent[0]?.model).toBe("test/small");
    expect(sent[0]?.messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(sent[0]?.response_format).toBeUndefined();
    expect(calls).toHaveLength(sent.length);
    expect(calls[0]).toMatchObject({ model: MODEL, costMicroUsd: 2000, createdAt: now() });
  });

  test("stops at the monthly cap, in dollars", async () => {
    const { converted } = await setup();
    const { row, sent } = await converted({ ...ENV, LLM_MONTHLY_CAP_USD: "0.001" });
    expect(row).toMatchObject({ status: "failed", error: "the monthly LLM cap is spent" });
    expect(sent).toHaveLength(1);
  });

  test("is off when no model is named", async () => {
    const { db } = await setup();
    expect(conversionFromEnv({}, { db, now })).toBeUndefined();
    expect(conversionFromEnv({ ...ENV, LLM_CONVERSION_MODEL: "" }, { db, now })).toBeUndefined();
  });

  test.each([
    ["no cap", { LLM_MONTHLY_CAP_USD: "" }, "LLM_MONTHLY_CAP_USD"],
    ["a cap that isn't a number", { LLM_MONTHLY_CAP_USD: "ten" }, "LLM_MONTHLY_CAP_USD"],
    ["a negative cap", { LLM_MONTHLY_CAP_USD: "-1" }, "LLM_MONTHLY_CAP_USD"],
    ["a provider with no key", { OPENROUTER_API_KEY: "" }, "LLM_CONVERSION_MODEL"],
    ["a model with no provider", { LLM_CONVERSION_MODEL: "small" }, "LLM_CONVERSION_MODEL"],
    ["an Anthropic model with no price", { LLM_CONVERSION_MODEL: "anthropic:x", ANTHROPIC_API_KEY: "k" }, "LLM_PRICES"],
    ["prices that aren't JSON", { LLM_PRICES: "{" }, "LLM_PRICES"],
    ["prices of the wrong shape", { LLM_PRICES: '{"x":{"inputMicroUsdPerMTok":"1"}}' }, "LLM_PRICES"],
  ])("refuses %s, naming the variable", async (_, change, variable) => {
    const { db } = await setup();
    expect(() => conversionFromEnv({ ...ENV, ...change }, { db, now })).toThrow(variable);
  });

  test("takes an Anthropic model with its price", async () => {
    const { db } = await setup();
    const conversion = conversionFromEnv(
      {
        LLM_CONVERSION_MODEL: "anthropic:x",
        LLM_MONTHLY_CAP_USD: "5",
        ANTHROPIC_API_KEY: "k",
        LLM_PRICES: '{"x":{"inputMicroUsdPerMTok":1000000,"outputMicroUsdPerMTok":5000000}}',
      },
      { db, now },
    );
    expect(conversion?.model).toBe("anthropic:x");
  });
});

// Target: apps/api/test/llm.test.ts
import { schema, withNamespace } from "@honestonions/db";
import { startTestServer, type TestDatabase, type TestServer } from "@honestonions/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { createFakeProvider } from "../src/llm/fake.ts";
import { createLlm, LlmCapExceededError, LlmOutputError, LlmUnknownModelError } from "../src/llm/llm.ts";

const ONE = "00000000-0000-4000-8000-000000000001";
const TWO = "00000000-0000-4000-8000-000000000002";
const Recipe = z.object({ title: z.string() });
const GOOD = '{"title":"Soup"}';
const usage = { inputTokens: 10, outputTokens: 5, costMicroUsd: 40 };

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
}, 60_000);
afterAll(async () => {
  await server.stop();
});

async function setup(replies: readonly (string | Error)[], monthlyCapMicroUsd = 1_000) {
  const database = await server.freshDatabase();
  const provider = createFakeProvider(replies, usage);
  const clock = { now: new Date("2027-01-15T12:00:00Z") };
  const llm = createLlm({ db: database.db, providers: { fake: provider }, monthlyCapMicroUsd, now: () => clock.now });
  const ask = (namespace = ONE, model = "fake:small") =>
    llm.complete({
      namespace,
      model,
      system: "Convert.",
      messages: [{ role: "user", content: "soup" }],
      schema: Recipe,
    });
  return { database, provider, clock, ask };
}

const calls = (database: TestDatabase, namespace = ONE) =>
  withNamespace(database.db, namespace, (tx) => tx.select().from(schema.llmCalls));

describe("Llm.complete", () => {
  test("returns output parsed by the schema, and logs the call", async () => {
    const { database, provider, ask } = await setup(['{"title":"Soup","extra":1}']);
    expect(await ask()).toEqual({ title: "Soup" });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({
      model: "small",
      system: "Convert.",
      messages: [{ role: "user", content: "soup" }],
    });
    expect(await calls(database)).toMatchObject([
      { namespaceId: ONE, model: "fake:small", ...usage, createdAt: new Date("2027-01-15T12:00:00Z") },
    ]);
  });

  test.each(["not json", '{"title":7}'])("repairs invalid output once: %s", async (bad) => {
    const { database, provider, ask } = await setup([bad, GOOD]);
    expect(await ask()).toEqual({ title: "Soup" });
    const repair = provider.requests[1]?.messages ?? [];
    expect(repair.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(repair[1]?.content).toBe(bad);
    expect(repair[2]?.content).toContain("did not match the schema");
    expect(await calls(database)).toHaveLength(2);
  });

  test("an empty reply is repaired without an empty assistant message", async () => {
    const { provider, ask } = await setup(["", GOOD]);
    expect(await ask()).toEqual({ title: "Soup" });
    expect(provider.requests[1]?.messages.map((message) => message.role)).toEqual(["user", "user"]);
  });

  test("gives up after one repair, with both calls logged", async () => {
    const { database, provider, ask } = await setup(["no", "still no", GOOD]);
    await expect(ask()).rejects.toThrow(LlmOutputError);
    expect(provider.requests).toHaveLength(2);
    expect(await calls(database)).toHaveLength(2);
  });

  test("a provider error is passed on, unrepaired", async () => {
    const { database, provider, ask } = await setup([new Error("overloaded"), GOOD]);
    await expect(ask()).rejects.toThrow("overloaded");
    expect(provider.requests).toHaveLength(1);
    expect(await calls(database)).toEqual([]);
  });

  test("a model with no configured provider is refused", async () => {
    const { provider, ask } = await setup([GOOD]);
    for (const model of ["other:small", "small", "toString:x"]) {
      await expect(ask(ONE, model)).rejects.toThrow(LlmUnknownModelError);
    }
    expect(provider.requests).toEqual([]);
  });

  test("the model keeps everything after the first colon", async () => {
    const { provider, ask } = await setup([GOOD]);
    await ask(ONE, "fake:vendor/model:free");
    expect(provider.requests[0]?.model).toBe("vendor/model:free");
  });
});

describe("the monthly cap", () => {
  test("refuses a call once the namespace has spent it, and only that namespace", async () => {
    const { database, provider, ask } = await setup([GOOD, GOOD, GOOD, GOOD], 80);
    await ask();
    await ask();
    await expect(ask()).rejects.toThrow(LlmCapExceededError);
    expect(provider.requests).toHaveLength(2);
    expect(await ask(TWO)).toEqual({ title: "Soup" });
    expect(await calls(database)).toHaveLength(2);
    expect(await calls(database, TWO)).toHaveLength(1);
  });

  test("starts over each UTC month", async () => {
    const { clock, ask } = await setup([GOOD, GOOD], 40);
    clock.now = new Date("2027-01-31T23:59:59Z");
    await ask();
    await expect(ask()).rejects.toThrow(LlmCapExceededError);
    clock.now = new Date("2027-02-01T00:00:00Z");
    expect(await ask()).toEqual({ title: "Soup" });
  });

  test("also stops the repair call", async () => {
    const { provider, ask } = await setup(["no", GOOD], 40);
    await expect(ask()).rejects.toThrow(LlmCapExceededError);
    expect(provider.requests).toHaveLength(1);
  });
});

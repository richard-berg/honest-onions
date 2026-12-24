// Target: apps/api/test/request.test.ts
import { OpenAPIHono } from "@hono/zod-openapi";
import { describe, expect, test } from "vitest";
import type { AppEnv } from "../src/context.ts";
import { SourceBody } from "../src/conversion.ts";
import { invalidField, jsonOf } from "../src/request.ts";

const app = new OpenAPIHono<AppEnv>();
app.use(async (c, next) => {
  c.set("ctx", { requestId: "r1" });
  await next();
});
app.post("/json", async (c) => {
  const json = await jsonOf(c);
  return json instanceof Response ? json : c.json(json);
});
app.post("/field", (c) => invalidField(c, "text"));

const send = (type: string, body: string) =>
  app.request("/json", { method: "POST", headers: { "Content-Type": type }, body });

describe("jsonOf", () => {
  test.each(["application/json", "Application/JSON; charset=utf-8"])("reads a body sent as %s", async (type) => {
    const response = await send(type, '{"a":1}');
    expect(await response.json()).toEqual({ body: { a: 1 } });
  });

  test("answers 415 for another content type", async () => {
    const response = await send("text/plain", '{"a":1}');
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({ type: "https://honestonions.org/problems/unsupported-media-type" });
  });

  test("answers 400 for a body that isn't JSON", async () => {
    const response = await send("application/json", "{");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ type: "https://honestonions.org/problems/malformed-request" });
  });
});

describe("invalidField", () => {
  test("answers 422 naming the body field", async () => {
    const response = await app.request("/field", { method: "POST" });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ errors: [{ pointer: "/body/text", code: "custom" }] });
  });
});

describe("SourceBody", () => {
  test("reads a source row's URL, ingredient lines, and directions", () => {
    const body = { source: {}, ingredients: ["bread"], directions: ["Toast it."] };
    expect(SourceBody.parse(body)).toEqual(body);
  });
});

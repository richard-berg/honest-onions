import { createRoute, z } from "@hono/zod-openapi";
import { describe, expect, test } from "vitest";
import { createApp, MAX_BODY_BYTES } from "../src/app.ts";
import { openApiDocument } from "../src/openapi.ts";
import { ProblemSchema, problemResponses, problemTypes, type ProblemSlug } from "../src/problems.ts";
import { parsePort } from "../src/server.ts";

/** An app with one JSON route and one that throws, and what it logged. */
function setup() {
  const logs: { fields: object; message: string }[] = [];
  const app = createApp({ logger: { error: (fields, message) => logs.push({ fields, message }) } });
  app.openapi(
    createRoute({
      method: "post",
      path: "/api/v1/things",
      request: {
        body: { required: true, content: { "application/json": { schema: z.object({ "a/b": z.string() }) } } },
      },
      responses: { 204: { description: "Made." }, ...problemResponses },
    }),
    (c) => c.body(null, 204),
  );
  app.get("/api/v1/throw", () => {
    throw new TypeError("secret");
  });
  return { app, logs };
}

/** Asserts a problem response and returns its body. */
async function expectProblem(res: Response, slug: ProblemSlug) {
  expect(res.status).toBe(problemTypes[slug].status);
  expect(res.headers.get("content-type")).toBe("application/problem+json");
  const body = ProblemSchema.parse(await res.json());
  expect(body.type).toBe(`https://honestonions.org/problems/${slug}`);
  expect(body.instance).toBe(`urn:uuid:${res.headers.get("x-request-id") ?? "missing"}`);
  return body;
}

const post = (body: string, type = "application/json") => ({ method: "POST", headers: { "Content-Type": type }, body });

describe("the API", () => {
  test("GET /api/v1/health is ok", async () => {
    const res = await setup().app.request("/api/v1/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("serves an OpenAPI 3.1 document with the health operation and the Problem schema", async () => {
    const { app } = setup();
    const res = await app.request("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    const doc = openApiDocument(app);
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.paths?.["/api/v1/health"]?.get?.operationId).toBe("getHealth");
    expect(Object.keys(doc.components?.schemas ?? {})).toContain("Problem");
  });

  test("an unknown path is a not-found problem", async () => {
    await expectProblem(await setup().app.request("/api/v1/nope"), "not-found");
  });

  test("an invalid body lists pointers and codes, never the input", async () => {
    const res = await setup().app.request("/api/v1/things", post('{"a/b": 1234}'));
    const body = await expectProblem(res, "validation-failed");
    expect(body.errors).toEqual([{ pointer: "/body/a~1b", code: "invalid_type" }]);
  });

  test("a body that isn't JSON is refused", async () => {
    const { app } = setup();
    await expectProblem(await app.request("/api/v1/things", post("{", "application/json")), "malformed-request");
    await expectProblem(await app.request("/api/v1/things", post("a", "text/plain")), "unsupported-media-type");
    const big = JSON.stringify({ "a/b": "x".repeat(MAX_BODY_BYTES) });
    await expectProblem(await app.request("/api/v1/things", post(big)), "payload-too-large");
  });

  test("an unexpected error is a 500 that logs the error's name and nothing it said", async () => {
    const { app, logs } = setup();
    await expectProblem(await app.request("/api/v1/throw"), "internal-error");
    expect(logs).toHaveLength(1);
    expect(logs[0]?.fields).toMatchObject({ method: "GET", errorName: "TypeError" });
    expect(JSON.stringify(logs)).not.toContain("secret");
  });

  test("parsePort defaults to 8080 and refuses anything but a port", () => {
    expect(parsePort(undefined)).toBe(8080);
    expect(parsePort("3000")).toBe(3000);
    for (const bad of ["", "0", "65536", "80a", "-1"]) expect(() => parsePort(bad)).toThrow(RangeError);
  });
});

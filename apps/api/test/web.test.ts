import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "hon-web-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "index.html"), "<p>shell</p>");
  await writeFile(join(root, "assets", "app.js"), "export {};");
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const get = (path: string) => createApp({ logger: { error: () => undefined }, webRoot: root }).request(path);

describe("serving the web client", () => {
  test("serves its files", async () => {
    const res = await get("/assets/app.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("export {};");
  });

  test.each(["/", "/library", "/recipes/abc"])("serves index.html at %s", async (path) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<p>shell</p>");
  });

  test.each(["/api/nope", "/api/v1/nope", "/assets/missing.js"])("%s is not found", async (path) => {
    const res = await get(path);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  test("the API still answers", async () => {
    expect(await (await get("/api/v1/health")).json()).toEqual({ status: "ok" });
  });
});

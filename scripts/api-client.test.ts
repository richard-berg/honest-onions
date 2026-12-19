import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { generateSchema, SCHEMA_PATH } from "../tooling/openapi/generate.ts";

test("the web client's API types match the OpenAPI document (fix with `pnpm api:client`)", async () => {
  expect((await readFile(SCHEMA_PATH, "utf8")).replaceAll("\r\n", "\n")).toBe(await generateSchema());
});

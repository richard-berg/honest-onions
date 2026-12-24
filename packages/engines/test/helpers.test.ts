// Target: packages/engines/test/helpers.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const src = join(import.meta.dirname, "../src");

describe("the engines' shared helpers", () => {
  test("isRecord is defined once, in core", () => {
    const defining = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => /\b(?:function isRecord\b|const isRecord =)/.test(readFileSync(join(src, file), "utf8")));
    expect(defining).toEqual(["core/entities.ts"]);
  });
});

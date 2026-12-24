// Target: packages/converters/test/helpers.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const src = join(import.meta.dirname, "../src");

const filesDefining = (name: string) => {
  const definition = new RegExp(`\\b(?:function ${name}\\b|const ${name} =)`);
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .filter((file) => definition.test(readFileSync(join(src, file), "utf8")));
};

describe("the converters' shared helpers", () => {
  test.each(["isRecord", "textField"])("%s is defined once", (name) => {
    expect(filesDefining(name)).toHaveLength(1);
  });
});

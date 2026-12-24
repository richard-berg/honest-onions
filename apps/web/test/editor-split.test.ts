// Target: apps/web/test/editor-split.test.ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const src = join(import.meta.dirname, "../src");
const read = (file: string) => readFileSync(join(src, file), "utf8");
const parts = ["ui/editor-edges.ts", "ui/editor-node.tsx", "ui/editor-panels.tsx"];

describe("the editor is split into parts", () => {
  test.each(parts)("the editor page imports %s", (file) => {
    expect(existsSync(join(src, file))).toBe(true);
    expect(read("pages/edit.tsx")).toContain(`from "../${file}"`);
  });

  test("neither the page nor a part is long", () => {
    const long = ["pages/edit.tsx", ...parts.filter((file) => existsSync(join(src, file)))].filter(
      (file) => read(file).trimEnd().split("\n").length > 400,
    );
    expect(long).toEqual([]);
  });
});

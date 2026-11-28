// Target: packages/engines/test/experimental.test.ts
// ADR-013 #6: the engine APIs are subpath exports marked @experimental until v1.0 (#23).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "../src");
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .map((f) => f.split("\\").join("/"))
  .filter((f) => f.endsWith(".ts") && f !== "cli.ts");

/** Each exported declaration's name, and the doc comment directly above it (or "" when there is none). */
function exportedDeclarations(source: string): { name: string; doc: string }[] {
  const lines = source.split(/\r?\n/);
  const found: { name: string; doc: string }[] = [];
  lines.forEach((line, i) => {
    const name = /^export (?:async )?(?:function|const|let|class|interface|type|enum) ([A-Za-z_$][\w$]*)/.exec(
      line,
    )?.[1];
    if (name === undefined) return;
    let end = i - 1;
    while (end >= 0 && lines[end]?.trim() === "") end--;
    if (!lines[end]?.trimEnd().endsWith("*/")) return found.push({ name, doc: "" });
    let start = end;
    while (start >= 0 && !lines[start]?.trimStart().startsWith("/**")) start--;
    found.push({ name, doc: start < 0 ? "" : lines.slice(start, end + 1).join("\n") });
  });
  return found;
}

/** TypeScript reads a JSDoc tag only at the start of a comment line, so the tag must stand on a line of its own. */
function hasExperimentalTag(doc: string): boolean {
  return doc.split("\n").some(
    (line) =>
      line
        .replace(/^\s*\/?\*+/, "")
        .replace(/\*\/\s*$/, "")
        .trim() === "@experimental",
  );
}

describe("engine exports are marked @experimental (ADR-013 #6)", () => {
  it("finds the engine sources and their exports", () => {
    expect(files).toContain("core/expand.ts");
    expect(files).toContain("schedule/fmt.ts");
    expect(files).not.toContain("cli.ts");
    const all = files.flatMap((f) => exportedDeclarations(readFileSync(join(src, f), "utf8")));
    expect(all.length).toBeGreaterThanOrEqual(69);
  });

  it.each(files)("every exported declaration in %s has a TSDoc comment with @experimental on its own line", (file) => {
    const missing = exportedDeclarations(readFileSync(join(src, file), "utf8"))
      .filter((d) => !hasExperimentalTag(d.doc))
      .map((d) => d.name);
    expect(missing).toEqual([]);
  });

  it("accepts the tag only on a line of its own", () => {
    expect(hasExperimentalTag("/** @experimental */")).toBe(true);
    expect(hasExperimentalTag("/**\n * Scales a thing.\n * @experimental\n */")).toBe(true);
    expect(hasExperimentalTag("/** Scales a thing. @experimental */")).toBe(false);
    expect(hasExperimentalTag("/** Not @experimental yet. */")).toBe(false);
  });

  it("reads a doc comment only when it sits directly above the export", () => {
    const source = [
      "/** Scales a thing.",
      " * @experimental",
      " */",
      "export function a() {}",
      "",
      "// @experimental",
      "export const b = 1;",
      "/** @experimental */",
      "",
      "export interface C {}",
      "export type D = string;",
    ].join("\n");
    expect(exportedDeclarations(source)).toEqual([
      { name: "a", doc: "/** Scales a thing.\n * @experimental\n */" },
      { name: "b", doc: "" },
      { name: "C", doc: "/** @experimental */" },
      { name: "D", doc: "" },
    ]);
  });
});

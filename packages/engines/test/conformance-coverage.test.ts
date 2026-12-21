import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** conformance/README.md maps every MUST of the spec to the data that pins it. */
const root = new URL("../../../", import.meta.url);
const spec = readFileSync(new URL("docs/spec/recipe-graph-0.1.md", root), "utf8");
const readme = readFileSync(new URL("conformance/README.md", root), "utf8");

/** The normative text of each section: section 1 defines the key words, and section 20 is what's still open. */
const sections = new Map(
  spec.split(/^## /m).flatMap((part) => {
    const n = Number(/^(\d+)\./.exec(part)?.[1]);
    return n >= 2 && n <= 19 ? [[n, part] as const] : [];
  }),
);

const rows = [...readme.matchAll(/^\| (\d+) \| (.+) \| (.+) \|$/gm)].map((m) => ({
  section: Number(m[1]),
  quote: (m[2] ?? "").replaceAll("\\|", "|"),
  cases: [...(m[3] ?? "").matchAll(/`([^`]+)`/g)].map((c) => c[1] ?? ""),
}));

describe("MUST coverage (conformance/README.md)", () => {
  it("quotes the spec, and names case files that exist", () => {
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(sections.get(row.section), row.quote).toContain(row.quote);
      expect(row.cases.length, row.quote).toBeGreaterThan(0);
      for (const c of row.cases) {
        expect(existsSync(new URL(`conformance/${c.replace(/\/\*$/, "")}`, root)), c).toBe(true);
      }
    }
  });

  it("has a row for every MUST", () => {
    const missing = [...sections].flatMap(([n, text]) => {
      const spans = rows
        .filter((r) => r.section === n)
        .map((r) => [text.indexOf(r.quote), text.indexOf(r.quote) + r.quote.length] as const);
      return [...text.matchAll(/\bMUST\b/g)]
        .filter((m) => !spans.some(([from, to]) => m.index >= from && m.index < to))
        .map((m) => `§${n}: …${text.slice(Math.max(0, m.index - 60), m.index + 60)}…`);
    });
    expect(missing).toEqual([]);
  });
});

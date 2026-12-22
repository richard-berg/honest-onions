import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bundle, EquipmentType, Implementation, LineageRecord, Product, Version } from "../src/index.ts";

/** Every member the schemas accept is in the spec (#351): an optional member can't be added without text. */
const spec = readFileSync(new URL("../../../docs/spec/recipe-graph-1.md", import.meta.url), "utf8");

/** The text of one `## n.` section. */
const section = (n: number) => spec.split(/^## /m).find((part) => part.startsWith(`${n}. `)) ?? "";

/** The member names of the first `{ a, b?, … }` list that follows `after` in a section. */
function listed(n: number, after: string): string[] {
  const text = section(n);
  const list = /`\{ ([^}]+) \}`/.exec(text.slice(text.indexOf(after)))?.[1] ?? "";
  return list.split(",").map((m) => m.trim().replace(/\?$/, ""));
}

const sorted = (names: readonly string[]) => [...names].sort();

describe("the spec's member lists", () => {
  it.each([
    ["Bundle", 2, "A Bundle is", Object.keys(Bundle.shape)],
    ["Product", 13, "13. Products", Object.keys(Product.shape)],
    ["EquipmentType", 15, "An **EquipmentType** is", Object.keys(EquipmentType.shape)],
    ["Version", 18, "A **Version** is", Object.keys(Version.shape)],
  ])("%s", (_name, n, after, keys) => {
    expect(sorted(listed(n, after))).toEqual(sorted(keys));
  });

  it("Implementation (the table in §6.1)", () => {
    const table = section(6).split("### 6.2")[0] ?? "";
    const names = table
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .flatMap((line) => [...(line.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? ""));
    expect(sorted(names)).toEqual(sorted(Object.keys(Implementation.shape)));
  });

  it("lineage records (the table in §18)", () => {
    for (const option of LineageRecord.options) {
      const kind = [...option.shape.kind.values][0];
      const row = section(18)
        .split("\n")
        .find((line) => line.startsWith(`| \`{ kind: "${kind}"`));
      const members = /`\{ ([^}]+) \}`/.exec(row ?? "")?.[1] ?? "";
      const names = members.split(",").map((m) => m.trim().replace(/\?$|:.*$/, ""));
      expect(sorted(names), kind).toEqual(sorted(Object.keys(option.shape)));
    }
  });
});

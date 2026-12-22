// The golden histories (fixtures/history/, #48): their Versions link up, lock, and expand.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { expand, lockIssues } from "../src/core/index.ts";
import { byId, historyDir, readHistory, resolved } from "./history.ts";

const names = readdirSync(historyDir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -".json".length))
  .sort();

describe("golden histories (fixtures/history)", () => {
  it("has histories", () => {
    expect(names.length).toBeGreaterThan(0);
  });

  for (const name of names) {
    it(`${name}: every parent is a Version of the file, and every Version locks and expands`, () => {
      const history = readHistory(name);
      const versions = byId(history);
      for (const [label, version] of Object.entries(history.versions)) {
        for (const parent of version.parents) expect(versions.has(parent), `${label}: ${parent}`).toBe(true);
        expect(lockIssues(version, versions), label).toEqual([]);
        const { lib, id } = resolved(history, version);
        expect(expand(lib, id).issues.map(String), label).toEqual([]);
      }
    });
  }
});

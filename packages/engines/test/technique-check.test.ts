// Target: packages/engines/test/technique-check.test.ts
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { loadLexicon } from "@honestonions/techniques";
import { buildLibrary, expand, techniqueIssues } from "../src/core/index.ts";
import { schedule } from "../src/schedule/index.ts";

const fixtures = join(import.meta.dirname, "../../../fixtures/recipes");
const lexicon = loadLexicon();

const bad = (technique: string) => ({ technique, text: "move it" });

const soup = {
  format: "recipe-graph/0.1",
  products: [{ id: "broth", name: "broth", storage: [{ condition: "freezer", max: "30 d", exit: bad("zap") }] }],
  implementations: [
    {
      id: "soup",
      params: {},
      produces: [{ port: "out", product: "broth" }],
      nodes: [
        { id: "boil", kind: "op", technique: "frobnicate", text: "boil" },
        {
          id: "rest",
          kind: "op",
          technique: "rest",
          text: "rest",
          in: ["boil"],
          storage: [{ condition: "fridge", max: "1 d", enter: bad("teleport") }],
        },
      ],
      outputs: { out: { from: "rest", storage: [{ condition: "fridge", max: "1 d", exit: bad("warp") }] } },
    },
  ],
};

/** A one-step recipe whose step says nothing about time, or says `time`. */
const untimed = (technique: string, time?: object) =>
  buildLibrary([
    Bundle.parse({
      format: "recipe-graph/0.1",
      products: [{ id: "broth", name: "broth" }],
      implementations: [
        {
          id: "soup",
          params: {},
          produces: [{ port: "out", product: "broth" }],
          nodes: [{ id: "only", kind: "op", technique, text: "do it", ...(time ? { time } : {}) }],
          outputs: { out: { from: "only" } },
        },
      ],
    }),
  ]);

describe("technique references resolve", () => {
  it("reports every unknown technique on a step or a storage step, in a fixed order", () => {
    const lib = buildLibrary([Bundle.parse(soup)]);
    expect(techniqueIssues(lib, lexicon.techniques)).toEqual([
      'product broth storage freezer exit: unknown technique "zap"',
      'soup/boil: unknown technique "frobnicate"',
      'soup/rest storage fridge enter: unknown technique "teleport"',
      'soup/out storage fridge exit: unknown technique "warp"',
    ]);
  });

  it("finds nothing unknown in the fixtures", () => {
    const bundles = readdirSync(fixtures)
      .filter((f) => f.endsWith(".json"))
      .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(fixtures, f), "utf8"))));
    const lib = buildLibrary(bundles);
    expect(lib.implementations.size).toBeGreaterThan(0);
    expect(techniqueIssues(lib, lexicon.techniques)).toEqual([]);
  });

  it("makes pnpm hon check fail on an unknown technique", () => {
    const dir = mkdtempSync(join(tmpdir(), "hon-technique-"));
    try {
      cpSync(fixtures, dir, { recursive: true });
      writeFileSync(join(dir, "zz-soup.json"), JSON.stringify(soup));
      const root = join(import.meta.dirname, "../../..");
      const run = () =>
        execFileSync(join(root, "node_modules/.bin/tsx"), ["packages/engines/src/cli.ts", "check", "--fixtures", dir], {
          cwd: root,
          stdio: "pipe",
        });
      expect(run).toThrow('soup/boil: unknown technique "frobnicate"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("a step with no time takes its technique's attention", () => {
  const only = (technique: string, withLexicon: boolean, time?: object) => {
    const lib = untimed(technique, time);
    return schedule(expand(lib, "soup"), lib, withLexicon ? { lexicon } : {}).tasks[0];
  };

  it("is hands-off when the technique is passive, and marked as a default", () => {
    expect(only("rest", true)).toMatchObject({ node: "only", load: 0, defaulted: true });
  });

  it("takes all of the cook when the technique is active, and is still marked", () => {
    expect(only("mix", true)).toMatchObject({ node: "only", load: 100, defaulted: true });
  });

  it("keeps the attention a step's time says, unmarked, even when the technique's differs", () => {
    const task = only("rest", true, { attention: "active", duration: "5 min" });
    expect(task).toMatchObject({ node: "only", load: 100 });
    expect(task).not.toHaveProperty("defaulted");
  });

  it("takes all of the cook, unmarked, without a lexicon", () => {
    const task = only("rest", false);
    expect(task).toMatchObject({ node: "only", load: 100 });
    expect(task).not.toHaveProperty("defaulted");
  });
});

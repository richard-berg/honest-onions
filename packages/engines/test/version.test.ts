import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Bundle, DRAFT_FORMAT, Implementation, implementationId, parseStrictJson } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, lockFor, lockIssues, usesIn, wrapLibrary } from "../src/core/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

const recipe = (id: string, uses: Record<string, unknown>[] = []) =>
  Implementation.parse({
    id,
    params: {},
    produces: [{ port: "out", product: id }],
    nodes: uses,
    outputs: {},
  });
const use = (id: string, implementation: string, version?: string) => ({
  id,
  kind: "use",
  product: implementation,
  qty: "1",
  measured: "after",
  select: { implementation, ...(version ? { version } : {}) },
});
const library = (...implementations: ReturnType<typeof recipe>[]) =>
  buildLibrary([{ format: DRAFT_FORMAT, implementations }]);
const byId = (wrapped: ReturnType<typeof wrapLibrary>) =>
  new Map([...wrapped.versions.values()].map((v) => [v.id, v.version]));
const get = (wrapped: ReturnType<typeof wrapLibrary>, id: string) => {
  const found = wrapped.versions.get(id);
  if (!found) throw new Error(`no Version of ${id}`);
  return found;
};

describe("wrapLibrary", () => {
  it("wraps every fixture recipe in a Version whose Lock resolves every pinned use and option", () => {
    const wrapped = wrapLibrary(lib);
    expect(wrapped.issues).toEqual([]);
    expect(wrapped.versions.size).toBe(lib.implementations.size);
    const versions = byId(wrapped);
    for (const { version } of wrapped.versions.values()) {
      expect(lockIssues(version, versions)).toEqual([]);
      const pinned = usesIn(version.implementation).filter((u) => "implementation" in u.use.select);
      expect(Object.keys(version.lock).sort()).toEqual(pinned.map((u) => u.at).sort());
    }
  });

  it("changes a parent's id when a child changes", () => {
    const parent = recipe("parent", [use("u", "child")]);
    const before = wrapLibrary(library(parent, recipe("child")));
    const after = wrapLibrary(library(parent, { ...recipe("child"), name: "Child" }));
    expect(get(after, "parent").id).not.toBe(get(before, "parent").id);
    expect(get(before, "parent").version.lock).toEqual({ u: get(before, "child").id });
  });

  it("locks an option that is a use as choice:option, and leaves a bought one out", () => {
    const option = (select: unknown) => ({ product: "child", qty: "1", measured: "after", select });
    const parent = recipe("parent", [
      {
        id: "c",
        kind: "choice",
        default: "made",
        options: { made: option({ implementation: "child" }), bought: option({ buy: {} }) },
      },
    ]);
    const wrapped = wrapLibrary(library(parent, recipe("child")));
    expect(Object.keys(get(wrapped, "parent").version.lock)).toEqual(["c:made"]);
  });

  it("gives no Version to recipes that depend on each other", () => {
    const wrapped = wrapLibrary(library(recipe("a", [use("u", "b")]), recipe("b", [use("u", "a")])));
    expect(wrapped.versions.size).toBe(0);
    expect(wrapped.issues).toEqual(["b/u: no Version of a to lock", "a/u: no Version of b to lock"]);
  });
});

describe("lockFor", () => {
  it("reports a use with no head", () => {
    expect(lockFor(recipe("parent", [use("u", "child")]), new Map())).toEqual({
      lock: {},
      issues: ["parent/u: no Version of child to lock"],
    });
  });
});

describe("lockIssues", () => {
  const child = recipe("child");
  const wrapped = wrapLibrary(library(recipe("parent", [use("u", "child")]), child, recipe("other")));
  const versions = byId(wrapped);
  const parent = get(wrapped, "parent").version;
  const other = get(wrapped, "other").id;
  const unknown = `sha-256:${"0".repeat(64)}`;

  it.each([
    ["a missing entry", {}, ["parent/u: not in the Lock"]],
    ["an unknown Version", { u: unknown }, [`parent/u: locked to unknown Version ${unknown}`]],
    ["another recipe's Version", { u: other }, ["parent/u: locked to a Version of other, not child"]],
    [
      "an entry no use pins",
      { u: get(wrapped, "child").id, x: other },
      ["parent/x: in the Lock, but no use pins a recipe there"],
    ],
  ])("reports %s", (_name, lock, issues) => {
    expect(lockIssues({ ...parent, lock }, versions)).toEqual(issues);
  });

  it("holds the Lock to a pinned content id", () => {
    const pinned = (id: string) => ({ ...parent, implementation: recipe("parent", [use("u", "child", id)]) });
    expect(lockIssues(pinned(implementationId(DRAFT_FORMAT, child)), versions)).toEqual([]);
    expect(lockIssues(pinned(unknown), versions)).toEqual([`parent/u: the locked Version isn't the pinned ${unknown}`]);
  });
});

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { localReferenceId, FORMAT, Ref, Version, canonicalVersion, implementationId, versionId } from "../src/index.ts";

const A = `sha-256:${"a".repeat(64)}`;
const B = `sha-256:${"b".repeat(64)}`;

const version = (extra: Record<string, unknown> = {}) =>
  Version.parse({
    format: FORMAT,
    implementation: {
      id: "t",
      params: {},
      produces: [{ port: "out", product: localReferenceId("p", "p") }],
      nodes: [],
      outputs: {},
    },
    parents: [],
    lock: {},
    ...extra,
  });

describe("Version", () => {
  it("hashes the JCS text of its canonical form", () => {
    const text =
      `{"format":"recipe-graph/2","implementation":{"id":"t","nodes":[],"outputs":{},"params":{},` +
      `"produces":[{"port":"out","product":"p-umdrnkvu3br"}]},"lock":{},"parents":[]}`;
    expect(versionId(version())).toBe(`sha-256:${createHash("sha256").update(text).digest("hex")}`);
  });

  it("is not the recipe's own content id", () => {
    const v = version();
    expect(versionId(v)).not.toBe(implementationId(v.format, v.implementation));
  });

  it("omits an empty meta and puts the recipe in canonical form", () => {
    const v = version({ meta: {} });
    v.implementation.tags = ["b", "a"];
    expect(canonicalVersion(v)).not.toHaveProperty("meta");
    expect(canonicalVersion(v).implementation.tags).toEqual(["a", "b"]);
    expect(versionId(version({ meta: {} }))).toBe(versionId(version()));
  });

  it("covers the parents (in order), the Lock, and meta", () => {
    const ids = [
      version(),
      version({ parents: [A] }),
      version({ parents: [A, B] }),
      version({ parents: [B, A] }),
      version({ lock: { x: A } }),
      version({ meta: { message: "less sugar" } }),
    ].map(versionId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([
    ["three parents", { parents: [A, B, `sha-256:${"c".repeat(64)}`] }],
    ["a repeated parent", { parents: [A, A] }],
    ["a lock entry that isn't a content id", { lock: { x: "v1" } }],
    ["a time that isn't UTC", { meta: { created: "2026-12-20T10:00:00+01:00" } }],
    ["a display counter", { seq: 1 }],
  ])("rejects %s", (_name, extra) => {
    expect(() => version(extra)).toThrow();
  });
});

describe("Ref", () => {
  it.each(["main", "stock/main", "try_less-salt"])("accepts the name %s", (name) => {
    expect(Ref.parse({ name, target: A, seq: 12 }).name).toBe(name);
  });

  it.each([
    ["an upper-case name", { name: "Main", target: A }],
    ["an empty path segment", { name: "a//b", target: A }],
    ["a zero counter", { name: "main", target: A, seq: 0 }],
  ])("rejects %s", (_name, ref) => {
    expect(Ref.safeParse(ref).success).toBe(false);
  });
});

describe("format versions (spec §2, §20)", () => {
  it.each(["recipe-graph/0.1", "recipe-graph/0.2", "recipe-graph/0-draft", "recipe-graph/2.1", "recipe-graph/1.0"])(
    "rejects a document that declares %s",
    (format) => {
      expect(() => version({ format })).toThrow("unknown format version");
    },
  );

  it("hashes only the major version, so a minor version keeps a document's ids", () => {
    const v = version();
    expect(implementationId("recipe-graph/2.7", v.implementation)).toBe(implementationId(FORMAT, v.implementation));
  });
});

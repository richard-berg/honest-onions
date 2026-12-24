import { FORMAT, Implementation, implementationId } from "@honestonions/recipe-schema";
import { describe, expect, it } from "vitest";
import { buildLibrary, lockIssues, wrapLibrary } from "../src/core/index.ts";

function recipe(id: string, source: Record<string, unknown> = { kind: "input", product: "base", qty: "1" }) {
  return Implementation.parse({
    id,
    params: {},
    produces: [{ port: "out", product: id }],
    nodes: [{ id: "source", ...source }],
    outputs: { out: { from: "source" } },
  });
}

const child = recipe("child");
const pin = implementationId(FORMAT, child);
const made = { product: "child", qty: "1", measured: "after", select: { implementation: "child", version: pin } };
const independent = recipe("independent");
const grandparent = recipe("grandparent", {
  kind: "use",
  product: "parent",
  qty: "1",
  measured: "after",
  select: { implementation: "parent" },
});

describe.each([
  { at: "source", node: { kind: "use", ...made } },
  {
    at: "source:made",
    node: { kind: "choice", default: "bought", options: { bought: { ...made, select: { buy: {} } }, made } },
  },
])("wrapLibrary with a pin at $at", ({ at, node }) => {
  const parent = recipe("parent", node);
  const wrap = (supplied: Implementation) =>
    wrapLibrary(buildLibrary([{ format: FORMAT, implementations: [grandparent, parent, supplied, independent] }]));

  it("withholds the parent and grandparent when the child has changed since it was pinned", () => {
    const edited = { ...child, name: "Edited child" };
    const { versions, issues } = wrap(edited);
    const byId = new Map([...versions.values()].map(({ id, version }) => [id, version]));
    for (const version of byId.values()) expect.soft(lockIssues(version, byId)).toEqual([]);

    expect
      .soft(issues)
      .toEqual([
        `parent/${at}: the locked Version isn't the pinned ${pin}`,
        "grandparent/source: no Version of parent to lock",
      ]);
    expect(versions.get("child")?.version.implementation).toEqual(edited);
    expect(versions.get("independent")?.version.implementation).toEqual(independent);
    expect(versions.has("parent")).toBe(false);
    expect(versions.has("grandparent")).toBe(false);
  });

  it("locks the parent and grandparent to their child Versions when the pin matches", () => {
    const { versions, issues } = wrap(child);
    expect(issues).toEqual([]);
    expect(versions.size).toBe(4);
    expect(versions.get("parent")?.version.lock).toEqual({ [at]: versions.get("child")?.id });
    expect(versions.get("grandparent")?.version.lock).toEqual({ source: versions.get("parent")?.id });
  });
});

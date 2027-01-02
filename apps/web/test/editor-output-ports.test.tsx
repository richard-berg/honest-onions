// @vitest-environment jsdom
import { localReferenceId, Version } from "@honestonions/recipe-schema";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { json, renderAt } from "./render.tsx";

const button = (name: string) => screen.findByRole("button", { name });

function open(version: Version) {
  const target = `sha-256:${"a".repeat(64)}`;
  const checked: Version[] = [];
  const saved: Version[] = [];
  const { user } = renderAt("/recipes/eggs/edit", {
    "GET /api/v1/recipes/eggs": () =>
      json({ ref: "eggs", target, seq: 1, updatedAt: "2026-12-20T00:00:00.000Z", version }),
    "POST /api/v1/recipes/eggs/check": async (request) => {
      checked.push(Version.parse(await request.json()));
      return json({ issues: [], findings: [] });
    },
    "POST /api/v1/recipes/eggs/versions": async (request) => {
      saved.push(Version.parse(await request.json()));
      return json({ id: `sha-256:${"b".repeat(64)}`, seq: 2 }, 201);
    },
  });
  return { user, checked, saved };
}

describe.each([
  { kind: "a string", input: "separate.whites" },
  { kind: "an object", input: { from: "separate.whites" } },
])("deleting a final step with $kind input reference", ({ input }) => {
  const version = Version.parse({
    format: "recipe-graph/2.0",
    implementation: {
      id: "eggs",
      params: {},
      produces: [
        { port: "out", product: localReferenceId("p", "whipped-whites") },
        { port: "yolks", product: localReferenceId("p", "egg-yolk") },
      ],
      nodes: [
        { id: "eggs", kind: "input", product: localReferenceId("p", "egg"), qty: "2 {egg}" },
        {
          id: "separate",
          kind: "op",
          technique: localReferenceId("t", "separate"),
          in: ["eggs"],
          out: { whites: {}, yolks: {} },
          text: "Separate the eggs.",
        },
        { id: "whip", kind: "op", technique: localReferenceId("t", "whip"), in: [input], text: "Whip the whites." },
      ],
      outputs: { out: { from: "whip", vessel: "bowl" }, yolks: { from: "separate.yolks" } },
    },
    parents: [],
    lock: {},
  });

  test("saves the whites port and leaves the yolks output unchanged", async () => {
    const { user, saved } = open(version);
    await user.click(await button("Delete Step 2 (whip)"));
    await user.click(await button("Save"));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(saved[0]?.implementation.outputs).toEqual({
      out: { from: "separate.whites", vessel: "bowl" },
      yolks: { from: "separate.yolks" },
    });
  });

  test("Undo restores the final step and the original outputs", async () => {
    const { user, checked } = open(version);
    await user.click(await button("Delete Step 2 (whip)"));
    await waitFor(() => {
      expect(checked.at(-1)?.implementation.nodes).toHaveLength(2);
    });
    await user.click(await button("Undo"));
    await waitFor(() => {
      expect(checked.at(-1)?.implementation).toEqual(version.implementation);
    });
  });
});

// Target: apps/web/test/lineage-draft.test.ts
import { Version } from "@honestonions/recipe-schema";
import { expect, test } from "vitest";
import { draftOn } from "../src/ui/draft.ts";

// #354: a later edit describes only its own change from `parents[0]`, so it starts without lineage.

test("a draft on a Version with lineage doesn't copy it", () => {
  const head = Version.parse({
    format: "recipe-graph/0.2",
    implementation: {
      id: "bread",
      produces: [{ port: "out", product: "bread" }],
      params: {},
      nodes: [{ id: "flour", kind: "input", product: "flour", qty: "100 g" }],
      outputs: { out: { from: "flour" } },
    },
    parents: [`sha-256:${"a".repeat(64)}`],
    lock: {},
    lineage: [{ kind: "extract", from: ["flour"], to: ["flour"], child: "dough" }],
  });
  const draft = draftOn(head, `sha-256:${"b".repeat(64)}`);
  expect(draft.lineage).toBeUndefined();
  expect(Version.safeParse(draft).success).toBe(true);
});

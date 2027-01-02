import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bundle, ReaderCase, Version, parseStrictJson, versionId } from "@honestonions/recipe-schema";
import { buildLibrary, graphIssues, lockIssues } from "../src/core/index.ts";

/** Documents a Reader must accept or refuse (conformance/reader/README.md). */
const DIR = new URL("../../../conformance/reader/", import.meta.url);

/** What our error or issue says for each reason a case can give. */
const REASONS: Readonly<Record<string, RegExp>> = {
  format: /format/,
  "reference-id": /reference ID/,
  "unknown-member": /unrecognized_keys/,
  quantity: /not a canonical quantity/,
  "rate-without-param": /no param counted in/,
  "port-without-output": /has no output/,
  "duplicate-node-id": /duplicate node id/,
  "dangling-reference": /unknown dependency/,
  "dangling-output": /from unknown node/,
  "unknown-slot": /unknown equipment slot/,
  "unknown-param": /unknown param/,
  "bind-without-source": /needs 'from' or 'product'/,
  cycle: /cycle among/,
  "open-input-qty": /open inputs take their quantity/,
  "nonhuman-role": /only human operations can require a performer role/,
  "placement-id": /duplicate placement/,
  "placement-vessel": /does not use vessel/,
  "placement-target": /is not an earlier placement/,
  "placement-input": /is not an input of this op/,
  "placement-slot": /does not use slot/,
  "per-batch-quantity":
    /per_batch needs one fixed count, mass, volume or length on a purchased input without a ratio_group/,
  "per-batch-draw": /per_batch needs one whole draw/,
  "per-batch-slot": /per_batch needs slot/,
  "control-not-op": /is not an op/,
  "step-not-comparable": /not comparable with/,
  "version-mismatch": /locked to sha-256:/,
  "bought-before": /measured as bought/,
  "unresolved-use": /unknown implementation/,
  "wrong-product": /does not produce/,
  "loosens-storage": /loosens/,
  "default-not-option": /is not an option/,
  polling: /only intermittent steps poll/,
  "is-a-cycle": /is_a cycle/,
  "is-a-unknown": /unknown is_a/,
  "serving-without-fact": /no serving fact/,
  "l0-ingredients": /L0 requires non-empty unparsed ingredient lines|expected string to have/,
  "l0-chain": /L0 requires an ordered chain/,
  "not-in-lock": /not in the Lock/,
  "extra-lock": /no use pins a recipe there/,
  "lock-wrong-recipe": /locked to a Version of/,
  "lock-pin-mismatch": /isn't the pinned/,
  "duplicate-parent": /duplicate parent/,
  "empty-state-list": /expected array to have/,
  "created-not-seconds": /Invalid ISO datetime/,
  "interject-shape": /interject/,
  "interject-time": /interject at .* is past/,
  "lineage-record": /first `to` is its `from`/,
  "lineage-repeated-id": /ids repeat/,
  "lineage-without-parent": /lineage needs a parent/,
  "unknown-allergen": /allergen/,
  "duration-member": /duration: unknown member/,
  "duration-row": /duration: .* isn't a value of/,
  "duration-by": /duration by non-state param/,
};

/** Everything our Reader has against the case's document: schema errors, or else its issues. */
function problems(c: ReaderCase): string[] {
  try {
    if (c.kind === "bundle") {
      const bundle = Bundle.parse(c.bundle);
      return [...buildLibrary([bundle]).issues, ...bundle.implementations.flatMap(graphIssues)];
    }
    const children = c.versions.map((v) => Version.parse(v));
    return lockIssues(Version.parse(c.version), new Map(children.map((v) => [versionId(v), v])));
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
}

const files = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort();

describe("reader conformance cases (conformance/reader)", () => {
  it.each(files)("%s", (file) => {
    const c = ReaderCase.parse(parseStrictJson(readFileSync(new URL(file, DIR), "utf8")));
    const found = problems(c);
    if (c.reject === undefined) {
      expect(found).toEqual([]);
      return;
    }
    const reason = REASONS[c.reject];
    if (!reason) throw new Error(`unknown reason ${c.reject}`);
    expect(found.length).toBeGreaterThan(0);
    for (const problem of found) expect(problem).toMatch(reason);
  });
});

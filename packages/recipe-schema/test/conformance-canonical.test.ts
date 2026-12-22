import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FORMAT,
  Implementation,
  Product,
  Version,
  canonicalForm,
  canonicalJson,
  canonicalProduct,
  canonicalVersion,
  contentId,
  formatMajor,
  parseStrictJson,
} from "../src/index.ts";

/** The golden vectors other implementations check themselves against (conformance/canonical/README.md). */
const DIR = new URL("../../../conformance/canonical/", import.meta.url);

/** What our error says for each reason a vector can give. */
const REASONS = {
  "duplicate-key": /duplicate key/,
  "non-integer-number": /non-integer number/,
  "unsafe-integer": /unsafe integer/,
  null: /null at/,
  "lone-surrogate": /lone surrogate/,
  "not-nfc": /not NFC/,
  "duplicate-set-element": /duplicate element in a set/,
} as const;

const base = {
  description: z.string().min(1),
  kind: z.enum(["value", "implementation", "product", "version"]),
  input: z.string(),
};
const Vector = z.union([
  z.strictObject({ ...base, canonical: z.string(), id: z.string() }),
  z.strictObject({
    ...base,
    reject: z.enum(Object.keys(REASONS) as [keyof typeof REASONS, ...(keyof typeof REASONS)[]]),
  }),
]);

function canonicalText(kind: z.infer<typeof base.kind>, input: string): string {
  const value = parseStrictJson(input);
  switch (kind) {
    case "value":
      return canonicalJson(value);
    case "implementation":
      return canonicalJson({ format: formatMajor(FORMAT), implementation: canonicalForm(Implementation.parse(value)) });
    case "product":
      return canonicalJson(canonicalProduct(Product.parse(value)));
    case "version": {
      const version = canonicalVersion(Version.parse(value));
      return canonicalJson({ ...version, format: formatMajor(version.format) });
    }
  }
}

const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));

describe("canonicalization vectors", () => {
  it("cover every rejection reason", () => {
    const reasons = files.flatMap((f) => {
      const v = Vector.parse(parseStrictJson(readFileSync(new URL(f, DIR), "utf8")));
      return "reject" in v ? [v.reject] : [];
    });
    expect(new Set(reasons)).toEqual(new Set(Object.keys(REASONS)));
  });

  it.each(files)("%s", (file) => {
    const v = Vector.parse(parseStrictJson(readFileSync(new URL(file, DIR), "utf8")));
    if ("reject" in v) {
      expect(() => canonicalText(v.kind, v.input)).toThrow(REASONS[v.reject]);
      return;
    }
    const text = canonicalText(v.kind, v.input);
    expect(text).toBe(v.canonical);
    expect(contentId(JSON.parse(text))).toBe(v.id);
  });
});

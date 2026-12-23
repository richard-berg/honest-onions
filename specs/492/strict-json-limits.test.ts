// Target: packages/recipe-schema/test/strict-json-limits.test.ts
import { describe, expect, it } from "vitest";
import { parseStrictJson, StrictJsonError } from "../src/index.ts";

const nested = (depth: number) => `${"[".repeat(depth)}${"]".repeat(depth)}`;

describe("__proto__ is an ordinary member name", () => {
  it("keeps the member as the object's own, and leaves the prototype alone", () => {
    const value = parseStrictJson('{"__proto__":{"a":1},"b":2}');
    expect(Object.keys(value as object)).toEqual(["__proto__", "b"]);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect((value as { a?: unknown }).a).toBeUndefined();
    expect(JSON.stringify(value)).toBe('{"__proto__":{"a":1},"b":2}');
  });

  it("rejects it twice as a duplicate", () => {
    expect(() => parseStrictJson('{"__proto__":1,"__proto__":2}')).toThrow(/duplicate key "__proto__"/);
  });
});

describe("nesting depth", () => {
  it("accepts 256 nested arrays or objects", () => {
    expect(() => parseStrictJson(nested(256))).not.toThrow();
    expect(() => parseStrictJson(`${'{"a":'.repeat(256)}1${"}".repeat(256)}`)).not.toThrow();
  });

  it.each([nested(257), nested(100_000), `${'{"a":'.repeat(257)}1${"}".repeat(257)}`])(
    "rejects anything deeper with a StrictJsonError (case %#)",
    (text) => {
      expect(() => parseStrictJson(text)).toThrow(StrictJsonError);
      expect(() => parseStrictJson(text)).toThrow(/nested more than 256 deep at line 1/);
    },
  );

  it("counts depth, not the number of siblings", () => {
    expect(() => parseStrictJson(`[${Array.from({ length: 1000 }, () => "[{}]").join(",")}]`)).not.toThrow();
  });
});

describe("every parse failure is a StrictJsonError", () => {
  it.each(['"\\x"', '"\\u12"', '"a\nb"', '{"\\q":1}', '"unterminated', "[1,", ""])("case %#", (text) => {
    expect(() => parseStrictJson(text)).toThrow(StrictJsonError);
  });
});

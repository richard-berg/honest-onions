import { describe, expect, it } from "vitest";
import {
  contentId,
  convertQuantity,
  displayQuantity,
  formatQuantity,
  formatRational,
  isCanonicalQuantity,
  parseLooseNumber,
  parseQuantity,
  parseStrictJson,
  quantityRatio,
  quantityToBase,
} from "../src/index.ts";

describe("quantity grammar", () => {
  it.each([
    "1/2 [cup_us]",
    "9/4 [lb_av]",
    "1 [cup_us] + 2 [tbs_us]",
    "30-45 s",
    ">=4 h",
    "~1 {pinch}",
    "5",
    "175-180 [degF]",
    "60 %",
    "-5 Cel",
    "-18--15 Cel",
    "-5-0 Cel",
    ">=-196 Cel",
  ])("round-trips canonical %s", (s) => {
    expect(formatQuantity(parseQuantity(s))).toBe(s);
    expect(isCanonicalQuantity(s)).toBe(true);
  });

  it.each(["0.5 [cup_us]", "2/4 [cup_us]", "1  cup", "1 [cup]", "3-2 min", ">=1-2 h", "1 1/2 [cup_us]", "4/1 g"])(
    "rejects %s",
    (s) => {
      expect(isCanonicalQuantity(s)).toBe(false);
    },
  );

  // Only a temperature may be negative (operator, 2026-11-01, #126); an amount below zero is an authoring error.
  it.each(["-5 g", "-1", "-1/2 [cup_us]", "-5 min", "-0 Cel", "-15--18 Cel", "--5 Cel"])("rejects negative %s", (s) => {
    expect(isCanonicalQuantity(s)).toBe(false);
  });

  it("reads human numerals exactly", () => {
    for (const s of ["½", "1/2", "0.5", "1⁄2"]) expect(formatRational(parseLooseNumber(s))).toBe("1/2");
    expect(formatRational(parseLooseNumber("2 1/4"))).toBe("9/4");
    expect(formatRational(parseLooseNumber("1½"))).toBe("3/2");
    expect(formatRational(parseLooseNumber("0.33"))).toBe("33/100");
  });

  it("converts with exact NIST factors", () => {
    expect(quantityRatio(parseQuantity("1 [cup_us]"), parseQuantity("1 [tbs_us]"))).toEqual({ n: 16n, d: 1n });
    expect(quantityRatio(parseQuantity("4 [foz_us]"), parseQuantity("1/2 [cup_us]"))).toEqual({ n: 1n, d: 1n });
    expect(quantityRatio(parseQuantity("1 [lb_av]"), parseQuantity("16 [oz_av]"))).toEqual({ n: 1n, d: 1n });
    expect(quantityRatio(parseQuantity("1 [cup_us]"), parseQuantity("1 g"))).toBeUndefined();
    const sum = quantityToBase(parseQuantity("1 [cup_us] + 2 [tbs_us]")).get("volume")!;
    expect(quantityRatio({ terms: [{ approx: false, lo: sum, unit: "mL" }] }, parseQuantity("9/8 [cup_us]"))).toEqual({
      n: 1n,
      d: 1n,
    });
  });

  it("displays for people", () => {
    expect(displayQuantity(parseQuantity("9/4 [lb_av]"))).toBe("2¼ lb");
    expect(displayQuantity(parseQuantity("1/2 [cup_us]"))).toBe("½ cup");
    expect(displayQuantity(parseQuantity("3/2 [cup_us]"))).toBe("1½ cups");
    expect(displayQuantity(parseQuantity(">=4 h"))).toBe("at least 4 hr");
    expect(displayQuantity(parseQuantity("175-180 [degF]"))).toBe("175–180 °F");
    expect(displayQuantity(parseQuantity("1 {pinch}"))).toBe("1 pinch");
    expect(displayQuantity(parseQuantity("1 [cup_us] + 2 [tbs_us]"))).toBe("1⅛ cups");
    expect(displayQuantity(parseQuantity("1 [tbs_us] + 1/2 [tsp_us]"))).toBe("about 1⅛ tbsp");
    // Only halves, thirds, quarters, and eighths are shown; anything else rounds and says "about" (operator, 2026-10-31).
    expect(displayQuantity(parseQuantity("27/32 [cup_us]"))).toBe("about ⅞ cup");
    expect(displayQuantity(parseQuantity("11/16 [cup_us]"))).toBe("about ⅔ cup");
    expect(displayQuantity(parseQuantity("1/16 [tsp_us]"))).toBe("about ⅛ tsp");
    expect(displayQuantity(parseQuantity("2/3-5/6 [cup_us]"))).toBe("about ⅔–⅞ cup");
    expect(displayQuantity(parseQuantity("3 mo"))).toBe("3 months");
    // Negative temperatures use a true minus sign, and a range beside one reads "to", not a dash.
    expect(displayQuantity(parseQuantity("-5 Cel"))).toBe("−5 °C");
    expect(displayQuantity(parseQuantity("-18--15 Cel"))).toBe("−18 to −15 °C");
    expect(displayQuantity(parseQuantity("-5-0 Cel"))).toBe("−5 to 0 °C");
    expect(displayQuantity(parseQuantity("-1/2 [degF]"))).toBe("−½ °F");
    expect(displayQuantity(parseQuantity("-27/32 Cel"))).toBe("about −⅞ °C");
  });

  it("converts across dimensions only through Product facts", () => {
    const facts = [{ qty: "1 [cup_us]", equals: "245 g" }];
    const cup = parseQuantity("1 [cup_us]");
    expect(convertQuantity(parseQuantity("490 g"), cup, [])).toBeUndefined();
    expect(formatQuantity(convertQuantity(parseQuantity("490 g"), cup, facts)!)).toBe("~2 [cup_us]");
    expect(formatQuantity(convertQuantity(parseQuantity("2 [cup_us]"), parseQuantity("1 g"), facts)!)).toBe("~490 g");
    expect(formatQuantity(convertQuantity(parseQuantity("8 [tbs_us]"), cup, facts)!)).toBe("1/2 [cup_us]");
    expect(displayQuantity(convertQuantity(parseQuantity("4 [oz_av]"), cup, facts)!)).toBe("about ½ cup");
  });
});

describe("strict JSON", () => {
  it("rejects duplicate keys, floats, and unsafe integers", () => {
    expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow(/duplicate key/);
    expect(() => parseStrictJson('{"a":1.5}')).toThrow(/non-integer/);
    expect(() => parseStrictJson('{"a":1e3}')).toThrow(/non-integer/);
    expect(() => parseStrictJson('{"a":9007199254740993}')).toThrow(/unsafe/);
    expect(parseStrictJson('{"a":[1,"x",true,{"b":"½"}]}')).toEqual({ a: [1, "x", true, { b: "½" }] });
  });
});

describe("content ids", () => {
  it("are JCS + SHA-256 with an algorithm prefix", () => {
    expect(contentId({ b: 1, a: "x" })).toBe(contentId({ a: "x", b: 1 }));
    expect(contentId({ a: "x" })).toMatch(/^sha-256:[0-9a-f]{64}$/);
  });

  it("rejects non-NFC strings and nulls", () => {
    expect(() => contentId({ a: "e\u0301" })).toThrow(/NFC/);
    expect(() => contentId({ a: null })).toThrow(/null/);
  });
});

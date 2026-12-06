// Target: packages/recipe-schema/test/convert-chain.test.ts
import { describe, expect, it } from "vitest";
import { convertQuantity, formatQuantity, parseQuantity } from "@honestonions/recipe-schema";

const convert = (q: string, like: string, facts: { qty: string; equals: string }[]) => {
  const out = convertQuantity(parseQuantity(q), parseQuantity(like), facts);
  return out && formatQuantity(out);
};

describe("convertQuantity chains two Product facts through one intermediate measure (#140)", () => {
  it("converts a named unit to another through the measure both facts share", () => {
    const facts = [
      { qty: "1 {pat}", equals: "5 g" },
      { qty: "1 {stick}", equals: "100 g" },
    ];
    expect(convert("1 {pat}", "1 {stick}", facts)).toBe("~1/20 {stick}");
    expect(convert("2 {stick}", "1 {pat}", facts)).toBe("~40 {pat}");
    expect(convert("1-2 {pat}", "1 {stick}", facts)).toBe("~1/20-1/10 {stick}");
  });

  it("chains across a volume-to-mass fact", () => {
    const facts = [
      { qty: "1 {stick}", equals: "1/2 [cup_us]" },
      { qty: "1 [cup_us]", equals: "200 g" },
    ];
    expect(convert("1 {stick}", "1 g", facts)).toBe("~100 g");
    expect(convert("50 g", "1 {stick}", facts)).toBe("~1/2 {stick}");
  });

  it("uses a direct fact when there is one, not a chain", () => {
    const facts = [
      { qty: "1 {stick}", equals: "1/2 [cup_us]" },
      { qty: "1 [cup_us]", equals: "200 g" },
      { qty: "1 {stick}", equals: "1/4 [lb_av]" },
    ];
    expect(convert("1 {stick}", "1 [oz_av]", facts)).toBe("~4 [oz_av]");
  });

  it("doesn't chain through two intermediate measures", () => {
    const facts = [
      { qty: "1 {pat}", equals: "5 g" },
      { qty: "1 [cup_us]", equals: "200 g" },
      { qty: "1 {stick}", equals: "1/2 [cup_us]" },
    ];
    expect(convert("1 {pat}", "1 {stick}", facts)).toBeUndefined();
  });

  it("still converts within a dimension exactly, with no facts", () => {
    expect(convert("8 [tbs_us]", "1 [cup_us]", [])).toBe("1/2 [cup_us]");
    expect(convert("1 {pat}", "1 {stick}", [])).toBeUndefined();
  });
});

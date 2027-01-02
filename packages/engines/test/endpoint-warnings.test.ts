// Target: packages/engines/test/endpoint-warnings.test.ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary } from "../src/core/index.ts";
import { renderImplementation } from "../src/render/index.ts";

// #336: a card shows what goes wrong short of or past a step's endpoint.

const creams = Bundle.parse(
  parseStrictJson(readFileSync(new URL("../../../fixtures/recipes/whipped-cream.json", import.meta.url), "utf8")),
);
const lib = buildLibrary([creams]);

const card = (id: string) => {
  const impl = lib.implementations.get(id);
  if (impl === undefined) throw new Error(`no fixture ${id}`);
  return renderImplementation(impl, lib).split("\n");
};
/** The lines under step `n`, trimmed: everything up to the next step or output. */
const under = (id: string, n: number) => {
  const lines = card(id);
  const i = lines.findIndex((line) => line.trim().startsWith(`${n}. `));
  const rest = lines.slice(i + 1);
  const end = rest.findIndex((line) => !line.startsWith("         "));
  return rest.slice(0, end).map((line) => line.trim());
};

describe("endpoint warnings on a recipe card", () => {
  it("shows a string overshoot after the endpoint", () => {
    expect(under("whipped-cream-by-hand", 2)).toEqual(["until {peak} stage", "too far: grainy"]);
  });

  it("shows a threshold undershoot, then overshoot, with display temperatures", () => {
    expect(under("chocolate-pots-de-creme", 4)).toEqual([
      "until 175–180 °F; coats the spoon; a line drawn through it keeps clean edges",
      "not far enough (below 170 °F): thin; the line does not hold",
      "too far (above 180 °F): curdles into visible lumps",
      "keeps ≤ 0 sec",
    ]);
  });

  it("shows the branch condition alone on a step without either warning", () => {
    expect(under("whipped-cream-by-hand", 1)).toEqual(["only for cold_tools = include"]);
  });
});

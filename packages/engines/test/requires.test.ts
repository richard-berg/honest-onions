import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bundle, parseStrictJson } from "@honestonions/recipe-schema";
import { buildLibrary, expand } from "../src/core/index.ts";

const dir = join(import.meta.dirname, "../../../fixtures/recipes");
const lib = buildLibrary(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Bundle.parse(parseStrictJson(readFileSync(join(dir, f), "utf8")))),
);

describe("requires on an input edge", () => {
  it("survives expansion on the consuming step, unscaled", () => {
    const x = expand(lib, "pie-shell-blind-baked", { params: { shells: "2 {shell}" } });
    const roll = x.nodes.find((n) => n.path === "roll");
    expect(roll?.inputs[0]?.requires).toEqual({ temp: "65-70 [degF]" });
  });
});

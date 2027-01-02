// Steps that share a pot need an order: the checks ask for one, and the prompt says how to give it.
import { describe, expect, test } from "vitest";
import { registry } from "../src/references.ts";
import { analyzePrompt, buildPrompt, inferPrompt } from "../src/prompts.ts";
import type { ConversionSource } from "../src/source.ts";
import { validateDraft } from "../src/validate.ts";

const SOURCE: ConversionSource = {
  id: "shanks",
  title: "Shanks",
  ingredients: ["2 shanks", "1 cup wine"],
  steps: ["Brown the shanks. Deglaze with the wine and pour it over the shanks."],
};

interface Options {
  readonly after?: readonly string[];
  /** The deglazing's own slot. */
  readonly slot?: string;
  readonly type?: string;
}

function problems({ after, slot = "pot", type = "dutch-oven" }: Options = {}): readonly string[] {
  const input = (id: string, qty: string, line: number) => ({
    id,
    kind: "input",
    product: id,
    qty,
    provenance: { spans: [`src-shanks ingredient ${String(line)}`] },
  });
  const op = (id: string, takes: readonly string[], more: object) => ({
    id,
    kind: "op",
    technique: id,
    in: takes,
    text: `${id}.`,
    time: { attention: "active", duration: "5 min" },
    provenance: { spans: ["src-shanks step 1"] },
    ...more,
  });
  const result = validateDraft(
    JSON.stringify({
      products: ["shank", "wine", "shanks"].map((slug) => ({ slug, name: slug })),
      implementations: [
        {
          id: "shanks",
          name: "Shanks",
          produces: [{ port: "out", product: "shanks" }],
          equipment: { pot: { type }, other: { type } },
          nodes: [
            input("shank", "2 {shank}", 1),
            input("wine", "1 [cup_us]", 2),
            op("brown", ["shank"], { uses: ["pot"] }),
            op("deglaze", ["wine"], { uses: [slot], ...(after === undefined ? {} : { after }) }),
            op("pour", ["brown", "deglaze"], {}),
          ],
          outputs: { out: { from: "pour" } },
        },
      ],
    }),
    SOURCE,
  );
  return result.ok ? [] : result.problems;
}

describe("steps that share a pot", () => {
  test("go back for repair when nothing orders them", () => {
    expect(problems()).toEqual([
      expect.stringContaining('shanks: these use "pot" with nothing to say which comes first: brown and deglaze'),
    ]);
  });

  test("renaming the Dutch oven does not remove its ordering check", () => {
    const vessel = registry.types.get("e-2r7bb2z85mw")!;
    const before = vessel.slug;
    try {
      vessel.slug = "braiser";
      expect(problems({ type: vessel.id })).toEqual([expect.stringContaining("brown and deglaze")]);
    } finally {
      vessel.slug = before;
    }
  });

  test("pass once one comes after the other, or each has its own pan", () => {
    expect(problems({ after: ["brown"] })).toEqual([]);
    expect(problems({ slot: "other" })).toEqual([]);
  });

  test("a tool or an oven may serve several at once", () => {
    for (const type of ["cutting-board", "oven", "burner"]) expect(problems({ type })).toEqual([]);
  });
});

test("the prompt asks for order in a pot, and for one op per piece of work", () => {
  for (const messages of [buildPrompt(SOURCE, ""), inferPrompt(SOURCE, "")]) {
    expect(messages[1]?.content).toContain("deglazing after the browning it scrapes up");
    expect(messages[1]?.content).toContain("One op is one piece of work");
    expect(messages[1]?.content).toContain("Count time the source leaves out");
  }
  expect(analyzePrompt(SOURCE, [])[1]?.content).toContain("One op is one piece of work");
});

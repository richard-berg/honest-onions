// Prompt version 2 (#470): the pipeline stamps params, every op needs a time, and what the prompts ask for.
import { Bundle } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import { bundleGraph, score } from "../src/eval.ts";
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "../src/example.ts";
import { convert, PROMPT_VERSION, validateDraft, type Complete } from "../src/index.ts";
import { conversionsDirectory } from "../src/intermediates.ts";
import { buildPrompt, inferPrompt } from "../src/prompts.ts";

type Json = Record<string, unknown>;

/** The example reply with one change to its Implementation. */
function reply(change: (impl: Json, nodes: Json[]) => void): string {
  const copy = structuredClone(EXAMPLE_BUNDLE);
  const [impl] = copy.implementations;
  change(impl ?? {}, impl?.nodes ?? []);
  return JSON.stringify(copy);
}

function paramsOf(text: string): unknown {
  const result = validateDraft(text, EXAMPLE_SOURCE);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return result.bundle.implementations[0]?.params;
}

function problemsOf(text: string): readonly string[] {
  const result = validateDraft(text, EXAMPLE_SOURCE);
  return result.ok ? [] : result.problems;
}

describe("params", () => {
  test("a reply without params passes with no repair, its params set from the yield", async () => {
    const without = reply((impl) => delete impl["params"]);
    const complete: Complete = () => Promise.resolve({ text: without, costUsd: 0 });
    const result = await convert(EXAMPLE_SOURCE, { complete });
    expect(result).toMatchObject({ calls: 3, failures: [] });
    expect(result.bundle?.implementations[0]?.params).toEqual({
      servings: { kind: "scale", default: "2 {slice}" },
    });
  });

  test("the yield wins over whatever params the model wrote", () => {
    const wrong = reply((impl) => (impl["params"] = { servings: { kind: "scale", default: "9 {slice}" } }));
    expect(paramsOf(wrong)).toEqual({ servings: { kind: "scale", default: "2 {slice}" } });
  });

  test("a recipe with no yield scales by the recipe", () => {
    const noYield = reply((impl) => {
      delete impl["params"];
      impl["produces"] = [{ port: "out", product: "garlic-toast" }];
    });
    expect(paramsOf(noYield)).toEqual({ servings: { kind: "scale", default: "1 {recipe}" } });
  });

  test("a bad or missing produces is reported where it is, not in params", () => {
    for (const produces of [undefined, "toast", [null], [{ port: "out", product: "garlic-toast", qty: "1.5 g" }]]) {
      const problems = problemsOf(reply((impl) => (impl["produces"] = produces))).join("\n");
      expect(problems).toContain("produces");
      expect(problems).not.toContain("params");
    }
  });
});

describe("time", () => {
  test("every op without a time is reported by name, and nothing else is", () => {
    const untimed = reply((_, nodes) => {
      delete nodes[4]?.["time"];
      delete nodes[6]?.["time"];
    });
    const problems = problemsOf(untimed);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("garlic-toast/mix: needs time");
    expect(problems[1]).toContain("garlic-toast/bake: needs time");
  });

  test("the repair loop asks for it", async () => {
    const good = JSON.stringify(EXAMPLE_BUNDLE);
    const replies = ["{}", reply((_, nodes) => delete nodes[4]?.["time"]), good];
    let call = 0;
    const complete: Complete = () => Promise.resolve({ text: replies[call++] ?? good, costUsd: 0 });
    const result = await convert(EXAMPLE_SOURCE, { complete });
    expect(result.failures).toEqual([{ stage: "build", problems: [expect.stringContaining("garlic-toast/mix")] }]);
    expect(result.bundle).toBeDefined();
  });

  test("a cached prompt-1 bundle with an untimed step still parses and scores", () => {
    const cached = JSON.parse(
      reply((impl, nodes) => {
        impl["params"] = { slices: { kind: "scale", default: "2 {slice}" } };
        delete nodes[4]?.["time"];
      }),
    ) as Json;
    const bundle = Bundle.parse({ format: "recipe-graph/1.0", ...cached });
    expect(score(bundleGraph(bundle), bundle).time).toEqual({ hit: 5, total: 6 });
  });
});

describe("prompts", () => {
  const build = buildPrompt(EXAMPLE_SOURCE, "{}")[1]?.content ?? "";
  const infer = inferPrompt(EXAMPLE_SOURCE, "{}")[1]?.content ?? "";

  test("ask for a time on every step, settings on heat steps, and ports on drains", () => {
    for (const prompt of [build, infer]) {
      expect(prompt).toContain('Every op has "time"');
      expect(prompt).toContain('Every op that applies heat has "settings"');
      expect(prompt).toContain('A drain or strain has an "out" port for each part');
      expect(prompt).toContain('"kind": "discard"');
      expect(prompt).not.toContain('"params"');
    }
  });

  test("ask for a wait step's storage limit, only as the source states it", () => {
    for (const prompt of [build, infer]) {
      expect(prompt).toContain('"storage"?: [{"condition"?: "fridge" | "freezer" | "counter", "max": "<quantity>"');
      expect(prompt).toContain('A wait step (chill, rest, proof, marinate) has "storage"');
      expect(prompt).toContain("only when the source states that limit. Never estimate one");
      expect(prompt).not.toContain('"hold"');
    }
  });

  test("ask for what to buy when a line measures only the prepped food", () => {
    for (const prompt of [build, infer]) {
      expect(prompt).toContain('"qty": "~1 {lemon}", "measured": "before"');
      expect(prompt).toContain('"equivalent": {"qty": "2 [tsp_us]", "measured": "after"}');
    }
  });

  test("a wait step's storage written as the prompt asks passes the checks", () => {
    for (const storage of [[{ condition: "fridge", max: "2 d" }], [{ max: "30 min" }]]) {
      expect(problemsOf(reply((_, nodes) => Object.assign(nodes[4] ?? {}, { storage })))).toEqual([]);
    }
  });

  test("the example leaves params out and sets every heat step", () => {
    expect(EXAMPLE_BUNDLE.implementations[0]).not.toHaveProperty("params");
    const heat = EXAMPLE_BUNDLE.implementations[0]?.nodes.filter((n) => ["preheat", "bake"].includes(n.id));
    expect(heat?.map((n) => "settings" in n && n.settings)).toEqual([{ oven: "400 [degF]" }, { oven: "400 [degF]" }]);
  });

  test("a drain written as the prompt asks passes the checks", () => {
    const drained = reply((impl, nodes) => {
      impl["outputs"] = { out: { from: "drain.solids" } };
      nodes.push(
        {
          id: "drain",
          kind: "op",
          technique: "drain",
          in: ["bake"],
          text: "Drain {bake}.",
          time: { attention: "active", duration: "1 min" },
          out: { solids: { product: "garlic-toast" }, liquid: { product: "butter-unsalted" } },
          provenance: { inferred: true },
        },
        { id: "toss", kind: "discard", in: ["drain.liquid"], provenance: { inferred: true } },
      );
    });
    expect(problemsOf(drained)).toEqual([]);
  });
});

test("a prompt version caches apart, and another version's directory can still be read", () => {
  expect(PROMPT_VERSION).toBe("4");
  expect(conversionsDirectory("data/", "some-model")).toBe("data/conversions/some-model/prompt-4");
  expect(conversionsDirectory("data/", "some-model", "1")).toBe("data/conversions/some-model/prompt-1");
});

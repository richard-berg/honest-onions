import { Bundle, localReferenceId, privateProductId } from "@honestonions/recipe-schema";
import { describe, expect, test } from "vitest";
import {
  convert,
  meter,
  openRouter,
  slug,
  SpendLimitError,
  validateDraft,
  type Complete,
  type Completion,
} from "../src/index.ts";
import { productBindings } from "../src/references.ts";
import { EXAMPLE_BUNDLE, EXAMPLE_SOURCE } from "../src/example.ts";

const good = JSON.stringify(EXAMPLE_BUNDLE);

/** The example with one change to its nodes. */
function broken(change: (nodes: Record<string, unknown>[]) => void): string {
  const copy = structuredClone(EXAMPLE_BUNDLE);
  const [impl] = copy.implementations;
  change(impl?.nodes ?? []);
  return JSON.stringify(copy);
}

function problemsOf(reply: string): string {
  const result = validateDraft(reply, EXAMPLE_SOURCE);
  return result.ok ? "" : result.problems.join("\n");
}

/** A model that gives these replies in order, then the last one again. */
function scripted(...replies: string[]): { complete: Complete; seen: number[] } {
  const seen: number[] = [];
  return {
    seen,
    complete: (messages): Promise<Completion> => {
      seen.push(messages.length);
      return Promise.resolve({ text: replies[seen.length - 1] ?? replies.at(-1) ?? "", costUsd: 0.5 });
    },
  };
}

describe("validateDraft", () => {
  test("the prompts' example passes every check, and the pipeline stamps format, maturity, and source", () => {
    const result = validateDraft(`\`\`\`json\n${good}\n\`\`\``, EXAMPLE_SOURCE);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.bundle.products?.[0]?.id).toBe(privateProductId("bread"));
    expect(result.bundle.format).toBe("recipe-graph/2.0");
    expect(result.bundle.implementations[0]?.maturity).toBe("L2");
    expect(result.bundle.sources?.[0]).toMatchObject({ id: "src-garlic-toast" });
  });

  test("reports bad JSON, schema errors, and a second Implementation", () => {
    expect(problemsOf("no")).toMatch(/^JSON:/);
    expect(problemsOf(broken((nodes) => Object.assign(nodes[0] ?? {}, { qty: "1.5 g" })))).toContain("qty");
    const [impl] = EXAMPLE_BUNDLE.implementations;
    expect(problemsOf(JSON.stringify({ ...EXAMPLE_BUNDLE, implementations: [impl, impl] }))).toContain("exactly one");
  });

  test("reports graph, product, and provenance faults", () => {
    expect(problemsOf(broken((nodes) => Object.assign(nodes[4] ?? {}, { in: ["ghost"] })))).toContain("ghost");
    expect(problemsOf(broken((nodes) => Object.assign(nodes[0] ?? {}, { product: "rye" })))).toContain('"rye"');
    expect(problemsOf(broken((nodes) => delete nodes[0]?.["provenance"]))).toContain("garlic-toast/bread: needs");
    expect(
      problemsOf(broken((nodes) => Object.assign(nodes[0] ?? {}, { provenance: { spans: ["src-x step 9"] } }))),
    ).toContain("unknown span");
  });

  test("reports a lint error: one output taken twice", () => {
    expect(problemsOf(broken((nodes) => Object.assign(nodes[6] ?? {}, { in: ["spread", "bread"] })))).toContain(
      "double-use",
    );
  });
});

describe("convert", () => {
  test("runs three stages and adds up the cost", async () => {
    const model = scripted("{}", good);
    const result = await convert(EXAMPLE_SOURCE, { complete: model.complete });
    expect(result).toMatchObject({ calls: 3, costUsd: 1.5, failures: [] });
    expect(result.bundle?.implementations[0]?.id).toBe("garlic-toast");
  });

  test("reuses a renamed Product's persisted ID and keeps local node and slot names", async () => {
    const id = localReferenceId("p", "former-bread-slug");
    const knownProductIds = new Map([["bread", id]]);
    const prompts: string[] = [];
    const result = await convert(EXAMPLE_SOURCE, {
      knownProducts: ["bread"],
      knownProductIds,
      complete: (messages) => {
        prompts.push(messages.map((m) => m.content).join("\n"));
        return Promise.resolve({ text: good, costUsd: 0 });
      },
    });
    expect(prompts).toHaveLength(3);
    expect(prompts[0]).toContain("Reuse these slugs where they fit: bread.");
    expect(prompts[2]).toContain(good);
    expect(prompts.join("")).not.toContain(id);
    expect(Bundle.safeParse(EXAMPLE_BUNDLE).success).toBe(false);
    const bundle = Bundle.parse(result.bundle);
    expect(bundle.products?.[0]).toEqual({ id, slug: "bread", name: "bread" });
    const impl = bundle.implementations[0]!;
    expect(impl.nodes[0]).toMatchObject({ id: "bread", product: id });
    expect(impl.nodes[4]).toMatchObject({ id: "mix", uses: ["bowl"], technique: expect.stringMatching(/^t-/) });
    expect(impl.equipment?.["bowl"]).toMatchObject({ type: expect.stringMatching(/^e-/), size: "small" });
  });

  test("rejects attempts to assign identities and collisions with reserved Product ids", () => {
    const copy = structuredClone(EXAMPLE_BUNDLE);
    Object.assign(copy.products[0]!, { id: localReferenceId("p", "other") });
    expect(problemsOf(JSON.stringify(copy))).toContain("omit the id");
    const known = new Map([["renamed", privateProductId("bread")]]);
    expect(validateDraft(good, EXAMPLE_SOURCE, known)).toMatchObject({
      ok: false,
      problems: ['products: conflicting slug "bread"'],
    });
  });

  test("recognizes registered aliases but suggests only the current slug", () => {
    const id = privateProductId("celery-root");
    const { knownProductIds, knownProducts } = productBindings([
      { id, slug: "celery-root", name: "Celery root", aliases: ["celeriac", "turnip-rooted celery"] },
    ]);
    expect(knownProducts).toEqual(["celery-root"]);
    expect(knownProductIds.get("celery-root")).toBe(id);
    expect(knownProductIds.get("celeriac")).toBe(id);
    expect(knownProductIds.has("turnip-rooted celery")).toBe(false);
  });

  test("rejects model-assigned aliases, including names held outside this draft", () => {
    const copy = structuredClone(EXAMPLE_BUNDLE);
    Object.assign(copy.products[0]!, { aliases: ["celeriac"] });
    const known = new Map([["celeriac", privateProductId("celery-root")]]);
    expect(validateDraft(JSON.stringify(copy), EXAMPLE_SOURCE, known)).toMatchObject({
      ok: false,
      problems: [expect.stringContaining("aliases")],
    });
  });

  test("asks for repair instead of inventing unknown technique or equipment ids", () => {
    const copy = structuredClone(EXAMPLE_BUNDLE);
    copy.implementations[0]!.equipment.bowl.type = "unknown-bowl";
    Object.assign(copy.implementations[0]!.nodes[4]!, { technique: "unknown-verb" });
    const problems = problemsOf(JSON.stringify(copy));
    expect(problems).toContain("unknown-bowl");
    expect(problems).toContain("unknown-verb");
  });

  test("repairs a failed reply with the problems appended to the conversation", async () => {
    const model = scripted("{}", "nope", good);
    const result = await convert(EXAMPLE_SOURCE, { complete: model.complete });
    expect(result.bundle).toBeDefined();
    expect(result.failures.map((f) => f.stage)).toEqual(["build"]);
    expect(model.seen).toEqual([2, 2, 4, 2]);
  });

  test("asks once more after an empty reply, then says the model gave no answer", async () => {
    const once = await convert(EXAMPLE_SOURCE, { complete: scripted("", "{}", good).complete });
    expect(once).toMatchObject({ calls: 4, costUsd: 2, failures: [] });
    expect(once.bundle).toBeDefined();
    await expect(convert(EXAMPLE_SOURCE, { complete: scripted("").complete })).rejects.toThrow(
      "the model gave no answer twice (likely out of output tokens): 2 calls, $1.0000",
    );
  });

  test("keeps stage 2's draft when stage 3 is empty", async () => {
    const result = await convert(EXAMPLE_SOURCE, { complete: scripted("{}", good, "").complete });
    expect(result.bundle).toBeDefined();
    expect(result.calls).toBe(4);
    expect(result.failures.map((f) => f.stage)).toEqual(["infer"]);
  });

  test("gives up after the cap, recording every failure", async () => {
    const result = await convert(EXAMPLE_SOURCE, { complete: scripted("{}", "nope").complete, maxRepairs: 1 });
    expect(result.bundle).toBeUndefined();
    expect(result.calls).toBe(3);
    expect(result.failures).toHaveLength(2);
  });

  test("keeps stage 2's draft when stage 3 fails", async () => {
    const result = await convert(EXAMPLE_SOURCE, { complete: scripted("{}", good, "nope").complete, maxRepairs: 0 });
    expect(result.bundle).toBeDefined();
    expect(result.failures.map((f) => f.stage)).toEqual(["infer"]);
  });
});

describe("meter", () => {
  test("records each call, warns once on crossing $50, and stops at $80", async () => {
    const recorded: number[] = [];
    const warned: number[] = [];
    const complete = meter(() => Promise.resolve({ text: "", costUsd: 20 }), {
      spentUsd: 35,
      record: (cost) => Promise.resolve(void recorded.push(cost)),
      warn: (total) => warned.push(total),
    });
    await complete([]);
    await complete([]);
    await complete([]);
    await expect(complete([])).rejects.toThrow(SpendLimitError);
    expect(recorded).toEqual([20, 20, 20]);
    expect(warned).toEqual([55]);
  });
});

describe("openRouter", () => {
  test("returns the reply and its cost, and throws on an HTTP error", async () => {
    const reply = { choices: [{ message: { content: "hi" } }], usage: { cost: 0.01 } };
    const ok = openRouter({ apiKey: "k", model: "m", fetch: () => Promise.resolve(Response.json(reply)) });
    expect(await ok([])).toEqual({ text: "hi", costUsd: 0.01 });
    const bad = openRouter({
      apiKey: "k",
      model: "m",
      fetch: () => Promise.resolve(new Response("no credit", { status: 402 })),
    });
    await expect(bad([])).rejects.toThrow("HTTP 402: no credit");
  });

  test("a reply with no content still counts toward the spend", async () => {
    const reply = { choices: [{ finish_reason: "length", message: { content: null } }], usage: { cost: 0.01 } };
    const recorded: number[] = [];
    const complete = meter(
      openRouter({ apiKey: "k", model: "m", fetch: () => Promise.resolve(Response.json(reply)) }),
      { spentUsd: 0, record: (cost) => Promise.resolve(void recorded.push(cost)), warn: () => undefined },
    );
    expect(await complete([])).toEqual({ text: "", costUsd: 0.01 });
    expect(recorded).toEqual([0.01]);
  });
});

test("slug makes ids from titles", () => {
  expect(slug("Crème brûlée (easy)!")).toBe("creme-brulee-easy");
  expect(slug("__")).toBe("recipe");
});

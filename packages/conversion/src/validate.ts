import { expand, buildLibrary, graphIssues, upstream, type Expansion } from "@honestonions/engines/core";
import { formatSuggestion, lintImplementation } from "@honestonions/engines/lint";
import {
  Bundle,
  FORMAT,
  StrictJsonError,
  canonicalProblems,
  isCanonicalQuantity,
  parseStrictJson,
  type Implementation,
} from "@honestonions/recipe-schema";
import { sourceRef, sourceSpans, type ConversionSource } from "./source.ts";

/** A draft bundle that passed every check (with lint warnings for the reviewer), or what to repair. */
export type Validation =
  | { readonly ok: true; readonly bundle: Bundle; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly problems: readonly string[] };

/** The JSON object in a model's reply: it may wrap it in a code fence or a sentence. */
export function jsonOf(reply: string): string {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  return start === -1 || end < start ? reply : reply.slice(start, end + 1);
}

/** The one scale param: the recipe's yield, or one batch of it when `produces` states none. */
function paramsOf(impl: object): Implementation["params"] {
  const produces: unknown = "produces" in impl ? impl.produces : undefined;
  const first: unknown = Array.isArray(produces) ? produces[0] : undefined;
  const qty = typeof first === "object" && first !== null && "qty" in first ? first.qty : undefined;
  // Anything else wrong with the yield is reported at produces, where the model can fix it.
  const yields = typeof qty === "string" && isCanonicalQuantity(qty) ? qty : "1 {recipe}";
  return { servings: { kind: "scale", default: yields } };
}

/** Sets the fields the pipeline owns, not the model: format, ids, maturity, params, and the source. */
function stamp(value: unknown, source: ConversionSource): unknown {
  if (typeof value !== "object" || value === null || !("implementations" in value)) return value;
  const { implementations } = value;
  if (!Array.isArray(implementations)) return value;
  return {
    ...value,
    format: FORMAT,
    sources: [
      {
        id: sourceRef(source),
        title: source.title,
        ...(source.url === undefined ? {} : { url: source.url }),
        license_status: "private-source",
      },
    ],
    implementations: implementations.map((impl: unknown) =>
      typeof impl === "object" && impl !== null
        ? { ...impl, id: source.id, maturity: "L2", params: paramsOf(impl) }
        : impl,
    ),
  };
}

/** Every node cites real source spans or says it was inferred (ADR-006). */
function provenanceProblems(impl: Implementation, source: ConversionSource): string[] {
  const known = sourceSpans(source);
  return impl.nodes.flatMap((node) => {
    const spans = node.provenance?.spans ?? [];
    const at = `${impl.id}/${node.id}`;
    const unknown = spans.filter((span) => !known.has(span)).map((span) => `${at}: unknown span "${span}"`);
    if (spans.length === 0 && node.provenance?.inferred !== true) {
      return [`${at}: needs provenance.spans, or provenance.inferred true if the source doesn't say it`];
    }
    return unknown;
  });
}

/** Every step has a `time`, which the scheduler needs. */
function timeProblems(impl: Implementation): string[] {
  return impl.nodes
    .filter((node) => node.kind === "op" && node.time === undefined)
    .map((node) => `${impl.id}/${node.id}: needs time, with attention and duration`);
}

/** Products that nodes and outputs name but the bundle doesn't define. */
function productProblems(bundle: Bundle): string[] {
  const defined = new Set((bundle.products ?? []).map((product) => product.id));
  const used = bundle.implementations.flatMap((impl) => [
    ...impl.produces.map((port) => port.product),
    ...impl.nodes.flatMap((node) => {
      if (node.kind === "input" || node.kind === "use") return [node.product];
      if (node.kind !== "choice") return [];
      return Object.values(node.options).flatMap((option) => [
        ...(option.product === undefined ? [] : [option.product]),
        ...("inputs" in option ? (option.inputs ?? []).map((input) => input.product) : []),
      ]);
    }),
  ]);
  return [...new Set(used)].filter((id) => !defined.has(id)).map((id) => `products: "${id}" is used but not defined`);
}

/**
 * What goes wrong when the optional nodes are left out, given the recipe expanded without and with them: a
 * step left with no food, required food that no longer reaches what the recipe makes, a step nothing waits for
 * any more (a preheat for optional toasting), or words that name what was left out.
 */
function omissionProblems(impl: Implementation, without: Expansion, withAll: Expansion): string[] {
  const reached = (exp: Expansion) => new Set(impl.produces.flatMap(({ port }) => [...upstream(exp, port)]));
  const before = reached(withAll);
  const after = reached(without);
  const awaited = (exp: Expansion) => new Set(exp.nodes.flatMap((node) => node.after));
  const [awaitedBefore, awaitedAfter] = [awaited(withAll), awaited(without)];
  const optional = new Set(impl.nodes.flatMap((node) => (node.optional === true ? [node.id] : [])));
  return without.nodes.flatMap(({ path, node, inputs }) => {
    const at = `${impl.id}/${path}`;
    if (node.kind === "op" && (node.in?.length ?? 0) > 0 && inputs.length === 0) {
      return [`${at}: works only on optional food, so mark it "optional": true`];
    }
    if (node.kind === "op" && (node.in?.length ?? 0) === 0 && awaitedBefore.has(path) && !awaitedAfter.has(path)) {
      return [
        `${at}: only optional steps wait for it: mark it "optional": true too, or, if a required step needs it, list it in that step's "after"`,
      ];
    }
    const named = node.kind === "op" ? [...node.text.matchAll(/\{([a-z0-9_-]+)\}/g)].flatMap(([, id]) => id ?? []) : [];
    const missing = named.filter((id) => optional.has(id));
    if (missing.length > 0) {
      return [`${at}: its text names {${missing.join("}, {")}}, which may be left out: reword it without that`];
    }
    if (node.optional !== true && before.has(path) && !after.has(path)) {
      return [
        `${at}: lost when the optional nodes are left out: mark it "optional": true too, or, if it is required, list what carries on first in the "in" of the optional op that takes it`,
      ];
    }
    return [];
  });
}

/** Equipment that holds one job at a time on or in the heat; an oven or a burner may hold several. */
const COOKING_VESSEL = /(^|-)(dutch-oven|\w*pot|\w*pan|skillet|wok|\w*cooker|casserole)$/;

/**
 * Pairs of steps that use the same pot or pan with no order between them. The scheduler would run them in any
 * order, such as deglazing before the browning (#565).
 */
function orderProblems(impl: Implementation): string[] {
  const ops = impl.nodes.filter((node) => node.kind === "op");
  const direct = new Map(
    impl.nodes.map((node) => [
      node.id,
      [
        ...("in" in node ? (node.in ?? []) : []).map((item) => (typeof item === "string" ? item : item.from)),
        ...(node.kind === "op" ? (node.after ?? []) : []),
      ].map((ref) => ref.split(".")[0] ?? ref),
    ]),
  );
  /** Everything that comes before a node. */
  const before = new Map(
    ops.map((op) => {
      const seen = new Set<string>();
      const queue = [op.id];
      for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
        for (const from of direct.get(id) ?? []) {
          if (seen.has(from)) continue;
          seen.add(from);
          queue.push(from);
        }
      }
      return [op.id, seen];
    }),
  );
  return Object.entries(impl.equipment ?? {}).flatMap(([slot, item]) => {
    if (!("type" in item) || typeof item.type !== "string" || !COOKING_VESSEL.test(item.type)) return [];
    const users = ops.filter((op) => op.uses?.includes(slot));
    const pairs = users.flatMap((a, i) =>
      users
        .slice(i + 1)
        .filter((b) => before.get(a.id)?.has(b.id) !== true && before.get(b.id)?.has(a.id) !== true)
        .map((b) => `${a.id} and ${b.id}`),
    );
    if (pairs.length === 0) return [];
    const more = pairs.length > 5 ? ` (and ${String(pairs.length - 5)} more pairs)` : "";
    return [
      `${impl.id}: these use "${slot}" with nothing to say which comes first: ${pairs.slice(0, 5).join("; ")}${more}. List the earlier in the later's "after", or, if they use separate pans, give each its own slot`,
    ];
  });
}

/** Checks a model's reply as a one-recipe draft bundle: strict JSON, schema, graph, provenance, times, lint, expansion. */
export function validateDraft(reply: string, source: ConversionSource): Validation {
  let value: unknown;
  try {
    value = parseStrictJson(jsonOf(reply));
  } catch (error) {
    if (!(error instanceof StrictJsonError)) throw error;
    return { ok: false, problems: [`JSON: ${error.message}`] };
  }
  const stamped = stamp(value, source);
  const notCanonical = canonicalProblems(stamped);
  if (notCanonical.length > 0) return { ok: false, problems: notCanonical };
  const parsed = Bundle.safeParse(stamped);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join("/")}: ${i.message}`) };
  }
  const bundle = parsed.data;
  const [impl, ...others] = bundle.implementations;
  if (impl === undefined || others.length > 0) {
    return { ok: false, problems: ["implementations: exactly one Implementation"] };
  }
  const library = buildLibrary([bundle]);
  const problems = [
    ...library.issues,
    ...productProblems(bundle),
    ...graphIssues(impl),
    ...provenanceProblems(impl, source),
  ];
  // Lint and expansion assume a sound graph.
  if (problems.length > 0) return { ok: false, problems };
  const findings = lintImplementation(impl, library);
  // Missing times don't unsettle the graph, so one repair covers them and the lint errors.
  const errors = [
    ...timeProblems(impl),
    ...orderProblems(impl),
    ...findings.filter((f) => f.severity === "error").map((f) => formatSuggestion(f)),
  ];
  if (errors.length > 0) return { ok: false, problems: errors };
  try {
    const without = expand(library, impl.id);
    const withAll = expand(library, impl.id, { includeOptional: true });
    const broken = [...new Set([...without.issues, ...withAll.issues])];
    if (broken.length > 0) return { ok: false, problems: broken };
    const lost = omissionProblems(impl, without, withAll);
    if (lost.length > 0) return { ok: false, problems: lost };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { ok: false, problems: [`expand: ${error.message}`] };
  }
  return { ok: true, bundle, warnings: findings.map((f) => formatSuggestion(f)) };
}

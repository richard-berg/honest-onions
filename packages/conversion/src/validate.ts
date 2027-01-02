import { expand, buildLibrary, graphIssues, type Expansion, type Library } from "@honestonions/engines/core";
import { formatSuggestion, lintImplementation } from "@honestonions/engines/lint";
import {
  Bundle,
  FORMAT,
  EquipmentTypeId,
  StrictJsonError,
  canonicalProblems,
  canonicalSetProblems,
  isCanonicalQuantity,
  parseQuantity,
  parseStrictJson,
  quantityRatio,
  type Implementation,
} from "@honestonions/recipe-schema";
import { assembleReferences } from "./references.ts";
import { sourceRef, sourceSpans, type ConversionSource } from "./source.ts";

type ValidDraft = { readonly ok: true; readonly bundle: Bundle; readonly warnings: readonly string[] };
type InvalidDraft = { readonly ok: false; readonly problems: readonly string[] };

/** A draft bundle that passed every check (with lint warnings for the reviewer), or what to repair. */
export type Validation = ValidDraft | InvalidDraft;

/** The JSON object in a model's reply: it may wrap it in a code fence or a sentence. */
export function jsonOf(reply: string): string {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  return start === -1 || end < start ? reply : reply.slice(start, end + 1);
}

/** The one scale param: the recipe's yield if it can be scaled, otherwise one batch. */
function paramsOf(impl: object): Implementation["params"] {
  const produces: unknown = "produces" in impl ? impl.produces : undefined;
  const first: unknown = Array.isArray(produces) ? produces[0] : undefined;
  const qty = typeof first === "object" && first !== null && "qty" in first ? first.qty : undefined;
  // Anything else wrong with the yield is reported at produces, where the model can fix it.
  if (typeof qty === "string" && isCanonicalQuantity(qty)) {
    const yieldQty = parseQuantity(qty);
    if (quantityRatio(yieldQty, yieldQty)) return { servings: { kind: "scale", default: qty } };
  }
  return { servings: { kind: "scale", default: "1 {recipe}" } };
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

/** Equipment that holds one job at a time on or in the heat; an oven or a burner may hold several. */
const COOKING_VESSELS = new Set(
  EquipmentTypeId.array().parse([
    "e-y9u2jmn4yah", // baking pan
    "e-nxybegwmdan", // cast iron skillet
    "e-2r7bb2z85mw", // Dutch oven
    "e-bxkwj7y9g3n", // pot
    "e-zp2pxj6epyb", // pressure cooker
    "e-mqkccubg28h", // roasting pan
    "e-8ctrdhpzcdr", // round cake pan
    "e-j7zyyd9rh85", // saucepan
    "e-jck88jxe2bc", // skillet
    "e-qumt9m96t3z", // stockpot
  ]),
);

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
    if (!item.type || !COOKING_VESSELS.has(item.type)) return [];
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
export function validateDraft(
  reply: string,
  source: ConversionSource,
  knownProductIds: ReadonlyMap<string, string> = new Map(),
): Validation {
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
  const unresolved = assembleReferences(stamped, knownProductIds);
  if (unresolved.length > 0) return { ok: false, problems: unresolved };
  const result = validateConversion(stamped, source);
  return result.ok ? { ok: true, bundle: result.bundle, warnings: result.warnings } : result;
}

interface CheckedConversion extends ValidDraft {
  readonly impl: Implementation;
  readonly library: Library;
  readonly expansion: Expansion;
}

/** Check one canonical conversion after reference resolution. Saved bundles must never be stamped again. */
export function validateConversion(value: unknown, source: ConversionSource): CheckedConversion | InvalidDraft {
  const parsed = Bundle.safeParse(value);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join("/")}: ${i.message}`) };
  }
  const bundle = parsed.data;
  const [impl, ...others] = bundle.implementations;
  if (impl === undefined || others.length > 0) {
    return { ok: false, problems: ["implementations: exactly one Implementation"] };
  }
  const setProblems = canonicalSetProblems(bundle);
  if (setProblems.length) return { ok: false, problems: setProblems };
  const library = buildLibrary([bundle]);
  const problems = [...library.issues, ...graphIssues(impl), ...provenanceProblems(impl, source)];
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
    const expansion = expand(library, impl.id);
    if (expansion.issues.length) return { ok: false, problems: [...expansion.issues] };
    return { ok: true, bundle, impl, library, expansion, warnings: findings.map((f) => formatSuggestion(f)) };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { ok: false, problems: [`expand: ${error.message}`] };
  }
}

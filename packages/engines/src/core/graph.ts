import {
  type ChoiceOption,
  type Implementation,
  type InItem,
  type Interjection,
  type MeasureKey,
  type Node,
  type OpNode,
  type Quantity,
  type Rational,
  type StorageEntry,
  type Term,
  ZERO,
  add,
  cmp,
  measureKey,
  parseQuantity,
  parseRate,
  termToBase,
} from "@honestonions/recipe-schema";
import { branchOwners } from "./choice-branches.ts";
import { bindingsOf } from "./bindings.ts";

type Time = NonNullable<OpNode["time"]>;

function hasMeasure(q: string, key: MeasureKey): boolean {
  return parseQuantity(q).terms.every((t) => measureKey(t) === key);
}

/**
 * Polling fields belong to intermittent steps: an interval or a count over the step, and a time per check.
 * @experimental
 */
export function attentionIssues(time: Time | undefined): string[] {
  const a = time?.attention;
  if (!a || typeof a === "string") return [];
  const issues: string[] = [];
  const set = (["polls", "poll_every", "poll_cost"] as const).filter((k) => a[k] !== undefined);
  if (a.class !== "intermittent" && set.length)
    issues.push(`${set.join(", ")}: only intermittent steps poll (this one is ${a.class})`);
  if (a.polls !== undefined && a.poll_every !== undefined) issues.push("polls and poll_every are exclusive");
  if (a.polls !== undefined && !hasMeasure(a.polls, "count")) issues.push(`polls ${a.polls} is not a count`);
  for (const k of ["poll_every", "poll_cost"] as const) {
    const q = a[k];
    if (q !== undefined && !hasMeasure(q, "time")) issues.push(`${k} ${q} is not a duration`);
  }
  return issues;
}

/**
 * Members a duration doesn't define (spec §11). The schema takes any string-valued record, so a misspelled
 * `overhead` is only caught here. A table's rows are checked against its state's values by `buildLibrary()`.
 * @experimental
 */
export function durationIssues(duration: Time["duration"]): string[] {
  if (duration === undefined || typeof duration === "string") return [];
  const keys = Object.keys(duration);
  const unknown =
    duration["by"] === undefined
      ? keys.filter((k) => k !== "per" && k !== "batch" && k !== "overhead")
      : keys.filter((k) => k === "batch" || k === "overhead");
  return unknown.map((k) => `duration: unknown member ${JSON.stringify(k)}`);
}

/**
 * attentionIssues and durationIssues for the enter/exit steps of storage entries, labelled by condition.
 * @experimental
 */
export function storageAttentionIssues(storage: readonly StorageEntry[] | undefined): string[] {
  return (storage ?? []).flatMap((s) =>
    (["enter", "exit"] as const).flatMap((k) =>
      [...attentionIssues(s[k]?.time), ...durationIssues(s[k]?.time?.duration)].map(
        (m) => `storage ${s.condition ?? "as made"} ${k}: ${m}`,
      ),
    ),
  );
}

/**
 * What is wrong with an edge's interjection into `op`: a time that isn't a duration, a percentage outside (0, 100],
 * or an `at` past the longest the op takes (when it has one plain, bounded duration).
 * @experimental
 */
export function interjectionIssues(interject: Interjection, op: OpNode): string[] {
  const issues: string[] = [];
  const duration = (name: string, q: string | undefined) => {
    if (q !== undefined && !hasMeasure(q, "time")) issues.push(`interject ${name} ${q} is not a duration`);
  };
  duration("cost", interject.cost);
  if ("for" in interject) duration("for", interject.for);
  if ("every" in interject) duration("every", interject.every);
  if (!("at" in interject)) return issues;
  const { at } = interject;
  const terms = parseQuantity(at).terms;
  if (terms.every((t) => t.unit === "%")) {
    const inRange = terms.every((t) => {
      const hi = t.hi ?? t.lo;
      return t.lo.n > 0n && hi.n <= 100n * hi.d;
    });
    if (!inRange) issues.push(`interject at ${at} is outside (0, 100] %`);
    return issues;
  }
  duration("at", at);
  const whole = op.time?.duration;
  if (issues.length || typeof whole !== "string" || !hasMeasure(whole, "time")) return issues;
  if (parseQuantity(whole).terms.some((t) => t.bound === ">=")) return issues;
  const longest = secondsOf(whole, "hi");
  if (cmp(secondsOf(at, "lo"), longest) > 0) issues.push(`interject at ${at} is past the step's ${whole}`);
  return issues;
}

/** A duration's lowest or highest total, in the base time unit. */
function secondsOf(q: string, end: "lo" | "hi"): Rational {
  return parseQuantity(q).terms.reduce((sum, t) => {
    const b = termToBase(t);
    const v = b && (end === "lo" ? b.lo : (b.hi ?? b.lo));
    return v ? add(sum, v) : sum;
  }, ZERO);
}

/** @experimental */
export function refOf(item: InItem): string {
  return typeof item === "string" ? item : item.from;
}

/**
 * "node.port" -> "node".
 * @experimental
 */
export const nodeOfRef = (ref: string) => ref.split(".")[0]!;

/**
 * Matches each instruction placeholder, capturing the local node or state name.
 * @experimental
 */
export function stepPlaceholderPattern(): RegExp {
  return /\{([a-z0-9_-]+)\}/g;
}

/** Input and ordering edges. Bindings get separate diagnostics naming the child input. */
function directDependencies(node: Node): string[] {
  const deps: string[] = [];
  if (node.kind === "choice")
    for (const o of Object.values(node.options)) {
      if (!("inline" in o)) continue;
      deps.push(...o.inline);
      if (typeof o.result === "string") deps.push(nodeOfRef(o.result));
      else if ("after" in o.result) deps.push(o.result.after);
    }
  if ("in" in node && node.in) deps.push(...node.in.map((i) => nodeOfRef(refOf(i))));
  if (node.kind === "op" && node.after) deps.push(...node.after);
  if (node.kind === "op")
    deps.push(...(node.control ?? []).flatMap((edge) => (edge.type === "start-when" ? [edge.from] : [])));
  return deps;
}

/** @experimental */
export function dependencies(node: Node): string[] {
  const deps = directDependencies(node);
  for (const [, binding] of bindingsOf(node)) if (binding.from) deps.push(nodeOfRef(binding.from));
  return deps;
}

/** A per-batch amount belongs to one whole draw. */
function batchInputIssue(impl: Implementation, id: string, slot: string): string | undefined {
  // Ordering an op after an input doesn't draw that input. Bindings and discard edges do.
  const consumers = impl.nodes.filter((n) =>
    n.kind === "op"
      ? n.in?.some((item) => nodeOfRef(refOf(item)) === id)
      : n.kind === "choice"
        ? Object.values(n.options).some(
            (o) => "inline" in o && typeof o.result === "string" && nodeOfRef(o.result) === id,
          ) || bindingsOf(n).some(([, b]) => b.from && nodeOfRef(b.from) === id)
        : dependencies(n).includes(id),
  );
  const [op] = consumers;
  if (consumers.length !== 1 || op?.kind !== "op" || Object.values(impl.outputs).some((o) => nodeOfRef(o.from) === id))
    return "per_batch needs exactly one consuming op and no other uses";
  const draws = op.in?.filter((item) => nodeOfRef(refOf(item)) === id) ?? [];
  const [draw] = draws;
  if (draws.length !== 1 || !draw || refOf(draw) !== id || (typeof draw !== "string" && (draw.qty || draw.as_needed)))
    return "per_batch needs one whole draw";
  if (!op.uses?.includes(slot) || !Object.hasOwn(impl.equipment ?? {}, slot))
    return `per_batch needs slot ${slot} on ${op.id}`;
  return undefined;
}

/** Presentation references stay inside an op, so none can introduce a dependency. */
function placementIssues(op: OpNode): string[] {
  if (!op.placements) return [];
  const issues: string[] = [];
  const inputs = new Set(op.in?.map(refOf));
  const slots = new Set(op.uses);
  const seen = new Set<string>();
  for (const { id, subject, at } of op.placements) {
    const label = `placement ${id}`;
    if (seen.has(id)) issues.push(`duplicate ${label}`);
    if ("from" in subject) {
      if (!inputs.has(subject.from)) issues.push(`${label}: ${subject.from} is not an input of this op`);
    } else if (!slots.has(subject.slot)) issues.push(`${label}: this op does not use slot ${subject.slot}`);
    if (at && "vessel" in at && !slots.has(at.vessel))
      issues.push(`${label}: this op does not use vessel ${at.vessel}`);
    if (at && "target" in at && !seen.has(at.target))
      issues.push(`${label}: ${at.target} is not an earlier placement in this op`);
    seen.add(id);
  }
  return issues;
}

/** A choice must have its default option. An amount can only reference a declared scale or quantity param. */
function nodeParamIssue(impl: Implementation, node: Node): string | undefined {
  if (node.kind === "choice" && !Object.hasOwn(node.options, node.default))
    return `default ${JSON.stringify(node.default)} is not an option`;
  if ((node.kind !== "input" && node.kind !== "use") || !node.qty?.startsWith("$")) return undefined;
  const name = node.qty.slice(1);
  const param = Object.hasOwn(impl.params, name) ? impl.params[name] : undefined;
  if (!param) return `unknown param ${node.qty}`;
  if (param.kind === "state") return `state param ${node.qty} is not a quantity`;
  return undefined;
}

/**
 * A rate can only be multiplied by a single term in its denominator unit.
 * @experimental
 */
export function rateTerm(q: Quantity): Term | undefined {
  return q.terms.length === 1 ? q.terms[0] : undefined;
}

/**
 * Missing outputs, unusable nodes, invalid param defaults and recipe graph cycles that prevent expansion.
 * @experimental
 */
export function unusableRecipe(impl: Implementation): {
  missingOutputs: string[];
  invalidBranches: boolean;
  badNodes: number[];
  badDefaults: { name: string; value: string }[];
  cycle: string | undefined;
  issues: string[];
} {
  const { outputIssues, paramAndCycleIssues, paramUnits, ...problems } = recipeChecks(impl);
  const { issues, badNodes } = nodeChecks(impl, paramUnits, "expansion");
  return { ...problems, badNodes, issues: [...outputIssues, ...issues, ...paramAndCycleIssues] };
}

/** Follow all result aliases, including inactive options. Check each path only once. */
function resultSources(ref: string, nodes: ReadonlyMap<string, Node>) {
  const sources: Pick<ChoiceOption, "product" | "state">[] = [];
  const seen = new Set<string>();
  const pending = [ref];
  for (const next of pending) {
    if (seen.has(next)) continue;
    seen.add(next);
    const node = nodes.get(nodeOfRef(next));
    if (node?.kind === "choice") {
      for (const option of Object.values(node.options)) {
        sources.push(option);
        if ("inline" in option && typeof option.result === "string") pending.push(option.result);
      }
    } else if (node?.kind === "op") {
      const port = node.out?.[next.split(".")[1] ?? ""];
      if (port) sources.push(port);
    } else if (node && node.kind !== "discard") sources.push(node);
  }
  return sources;
}

/** Validate every alternative, including branches no current Cook reaches. */
function branchIssues(impl: Implementation) {
  const nodes = new Map(impl.nodes.map((n) => [n.id, n]));
  const owners = branchOwners(impl);
  const issues: string[] = [];
  if (
    !owners.size &&
    !impl.nodes.some((n) => n.kind === "choice" && Object.values(n.options).some((o) => "inline" in o))
  )
    return issues;
  const at = (id: string, message: string) => issues.push(`${impl.id}/${id}: ${message}`);
  // A private step can see inputs shared by every enclosing alternative.
  // Stop at a repeated owner. The ordinary cycle check diagnoses that graph.
  const visible = (id: string, dependency: string) => {
    const source = owners.get(dependency);
    if (!source) return true;
    let owner = owners.get(id);
    for (let depth = 0; owner && depth < owners.size; depth++) {
      if (owner.scope === source.scope) return true;
      owner = owners.get(owner.choice.id);
    }
    return false;
  };
  const absent = new Set<string>();
  const controls = new Set<string>();
  for (const n of impl.nodes) {
    if (n.kind !== "choice") continue;
    const options = Object.values(n.options);
    if (!options.some((o) => "inline" in o)) continue;

    const food = options.filter((o) => !("inline" in o) || typeof o.result === "string");
    if (food.length && options.some((o) => "inline" in o && typeof o.result !== "string" && "after" in o.result))
      at(n.id, "control and food results cannot share a choice");
    const products = new Set(food.filter((o) => "inline" in o).flatMap((o) => (o.product ? [o.product] : [])));
    if (products.size > 1) at(n.id, "incompatible result Products");
    for (const [key, o] of Object.entries(n.options)) {
      if (!("inline" in o)) continue;
      const scope = n.id + ":" + key;
      const unique = new Set<string>();
      for (const member of o.inline) {
        if (!nodes.has(member)) at(scope, "unknown private node " + member);
        if (owners.get(member)?.scope !== scope || unique.has(member)) at(scope, "duplicate private node " + member);
        unique.add(member);
      }
      const r = o.result;
      if (typeof r !== "string" && "absent" in r) {
        absent.add(n.id);
        continue;
      }
      const ref = typeof r === "string" ? r : r.after;
      const id = nodeOfRef(ref);
      const target = nodes.get(id);
      if (!target) at(scope, "unknown result " + ref);
      if (owners.get(id)?.scope !== scope && !visible(n.id, id)) at(scope, "private result " + ref);
      if (typeof r !== "string") {
        controls.add(n.id);
        if (target?.kind !== "op") at(scope, "control result must name an operation");
      } else {
        if (o.product || o.state) {
          for (const source of resultSources(ref, nodes)) {
            if (source.product && o.product && source.product !== o.product)
              at(scope, "result Product does not match " + ref);
            for (const [key, expected] of Object.entries(o.state ?? {})) {
              const actual = source.state?.[key];
              if (actual !== undefined && ![actual].flat().every((v) => [expected].flat().includes(v)))
                at(scope, "result state does not match " + ref);
            }
          }
        }
        if (target?.kind === "discard") at(scope, "discard cannot supply a result");
        const port = ref.split(".")[1];
        if (port && target?.kind === "op" && !Object.hasOwn(target.out ?? {}, port))
          at(scope, "unknown result port " + ref);
        if (port && target && target.kind !== "op" && (target.kind !== "use" || "buy" in target.select))
          at(scope, "invalid result port " + ref);
      }
    }
  }
  for (const n of impl.nodes) {
    for (const [, binding] of bindingsOf(n)) {
      if (!binding.from) continue;
      const source = nodeOfRef(binding.from);
      if (absent.has(source)) at(n.id, "binding may be absent " + binding.from);
      if (controls.has(source)) at(n.id, "control choice cannot supply a binding " + source);
      if (n.kind === "choice" && !visible(n.id, source)) at(n.id, "private dependency " + source);
    }
    if (n.kind === "choice")
      for (const option of Object.values(n.options))
        if ("inline" in option && typeof option.result === "string") {
          const source = nodeOfRef(option.result);
          if (absent.has(source) || controls.has(source)) at(n.id, "result may be absent " + source);
        }
    // Choice membership and result references have option-specific rules above.
    if (n.kind !== "choice") {
      const refs = dependencies(n);
      if (n.kind === "op")
        for (const edge of n.control ?? []) if (edge.type === "finish-together") refs.push(edge.with);
      for (const dep of refs) if (!visible(n.id, dep)) at(n.id, "private dependency " + dep);
    }
    if ("in" in n)
      for (const draw of n.in ?? []) {
        const id = nodeOfRef(refOf(draw));
        if (controls.has(id)) at(n.id, "control choice cannot supply food " + id);
        if (absent.has(id) && (typeof draw === "string" || !draw.accepts_absence || draw.timing))
          at(n.id, "required draw may be absent " + id);
      }
  }
  for (const [port, out] of Object.entries(impl.outputs)) {
    const id = nodeOfRef(out.from);
    if (owners.has(id) || absent.has(id) || controls.has(id)) at(port, "output needs a shared food result");
  }
  return issues;
}

/** Keep the two groups separate so graphIssues can report node and reference issues between them. */
function recipeChecks(impl: Implementation) {
  const { id: scope } = impl;
  const missingOutputs: string[] = [];
  for (const { port } of impl.produces) if (!Object.hasOwn(impl.outputs, port)) missingOutputs.push(port);
  const outputIssues = missingOutputs.map((port) => `${scope}: produces port ${port} has no output`);
  const branches = branchIssues(impl);
  outputIssues.push(...branches);
  const badDefaults: { name: string; value: string }[] = [];
  const paramUnits = new Set<string>();
  for (const [name, p] of Object.entries(impl.params)) {
    if (p.kind === "state") continue;
    try {
      const unit = rateTerm(parseQuantity(p.default))?.unit;
      if (unit !== undefined) paramUnits.add(unit);
    } catch {
      badDefaults.push({ name, value: p.default });
    }
  }
  let cycle: string | undefined;
  try {
    topoOrder(impl.nodes);
  } catch (e) {
    cycle = (e as Error).message;
  }
  const paramAndCycleIssues = badDefaults.map(
    ({ name, value }) => `${scope}: param ${name} default ${JSON.stringify(value)} is not a quantity`,
  );
  if (cycle !== undefined) paramAndCycleIssues.push(`${scope}: ${cycle}`);
  return {
    missingOutputs,
    invalidBranches: branches.length > 0,
    badDefaults,
    cycle,
    paramUnits,
    outputIssues,
    paramAndCycleIssues,
  };
}

/**
 * Structural problems in one Implementation: dangling references, unknown slots and params, cycles.
 * @experimental
 */
export function graphIssues(impl: Implementation): string[] {
  const { outputIssues, paramUnits, paramAndCycleIssues } = recipeChecks(impl);
  const { issues, ids } = nodeChecks(impl, paramUnits, "all");
  for (const [port, { from }] of Object.entries(impl.outputs)) {
    if (!ids.has(nodeOfRef(from))) issues.push(`${impl.id}: output ${port} from unknown node ${from}`);
  }
  for (const [port, out] of Object.entries(impl.outputs)) {
    for (const m of storageAttentionIssues(out.storage)) issues.push(`${impl.id}: output ${port} ${m}`);
  }
  return [...outputIssues, ...issues, ...paramAndCycleIssues];
}

/** Validate the single measured draw of a quantity-dependent duration.
 * @experimental
 */
export function timingIssues(impl: Implementation) {
  const nodes = new Map(impl.nodes.map((n) => [n.id, n]));
  return impl.nodes.flatMap((node) => {
    const issue = timingIssue(node, nodes);
    return issue ? [`${impl.id}/${node.id}: ${issue}`] : [];
  });
}

function timingIssue(node: Node, nodes: ReadonlyMap<string, Node>) {
  if (node.kind !== "op" && node.kind !== "discard") return;
  const duration = node.kind === "op" ? node.time?.duration : undefined;
  const per = typeof duration === "object" && duration["per"] !== undefined;
  const marked = node.in?.filter((i) => typeof i !== "string" && i.timing) ?? [];
  if (!per) return marked.length ? "timing requires a duration with per" : undefined;
  if (marked.length !== 1 || !marked[0]) return "mark exactly one timing input";
  const ref = refOf(marked[0]);
  const source = nodes.get(nodeOfRef(ref));
  const port = ref.split(".")[1];
  if (
    !source ||
    source.kind === "discard" ||
    (port && source.kind === "use" && "buy" in source.select) ||
    (port && source.kind !== "use" && (source.kind !== "op" || !Object.hasOwn(source.out ?? {}, port)))
  )
    return "invalid timing source " + ref;
  return;
}

/** Keep node issues in graph order, checking only those that prevent expansion on the API's read and write paths. */
function nodeChecks(impl: Implementation, paramUnits: ReadonlySet<string>, mode: "all" | "expansion") {
  const { nodes, id: scope } = impl;
  const badNodes = new Set<Node>();
  const issues: string[] = [];
  const at = (n: Node, msg: string) => issues.push(`${scope}/${n.id}: ${msg}`);
  const unusable = (n: Node, msg: string) => {
    badNodes.add(n);
    at(n, msg);
  };
  const ids = new Map<string, Node>();
  for (const n of nodes) {
    if (ids.has(n.id)) unusable(n, "duplicate node id");
    ids.set(n.id, n);
  }
  const slots = new Set(Object.keys(impl.equipment ?? {}));
  const params = impl.params;
  const rateOk = (n: Node, q: string | undefined) => {
    const r = q === undefined ? undefined : parseRate(q);
    if (r && !paramUnits.has(r.per)) unusable(n, `${q}: no param counted in ${r.per}`);
  };
  for (const n of nodes) {
    if (n.kind === "input" || n.kind === "use") rateOk(n, n.qty);
    if (n.kind === "choice") for (const o of Object.values(n.options)) rateOk(n, o.qty);
    if ("in" in n)
      for (const i of n.in ?? []) {
        if (typeof i === "string") continue;
        rateOk(n, i.qty);
        if (mode === "expansion" || i.interject === undefined) continue;
        if (n.kind !== "op") at(n, "only an op's input can interject");
        else for (const m of interjectionIssues(i.interject, n)) at(n, m);
      }
    for (const [, binding] of bindingsOf(n)) rateOk(n, binding.qty);
  }
  for (const n of nodes) {
    const timing = timingIssue(n, ids);
    if (timing) unusable(n, timing);
    const issue = nodeParamIssue(impl, n);
    if (n.kind === "input" && n.per_batch) {
      const batchIssue = batchInputIssue(impl, n.id, n.per_batch);
      if (batchIssue) unusable(n, batchIssue);
    }
    if (mode === "expansion") {
      if (issue !== undefined) unusable(n, issue);
      continue;
    }
    for (const d of directDependencies(n)) if (!ids.has(d)) at(n, `unknown dependency ${JSON.stringify(d)}`);
    if (n.kind === "choice" && issue !== undefined) at(n, issue);
    if (n.kind === "op") {
      for (const issue of placementIssues(n)) at(n, issue);
      const duration = n.time?.duration;
      for (const m of [...attentionIssues(n.time), ...durationIssues(duration), ...storageAttentionIssues(n.storage)])
        at(n, m);
      const by = typeof duration === "string" ? undefined : duration?.["by"];
      if (by !== undefined && params[by]?.kind !== "state") at(n, `duration by non-state param ${by}`);
      for (const s of n.uses ?? []) if (!slots.has(s)) at(n, `unknown equipment slot ${JSON.stringify(s)}`);
      for (const edge of n.control ?? []) {
        const ref = edge.type === "start-when" ? edge.from : edge.with;
        const target = ids.get(ref);
        if (!target) at(n, `unknown control edge target ${JSON.stringify(ref)}`);
        else if (target.kind !== "op") at(n, `control edge target ${JSON.stringify(ref)} is not an op`);
        if (edge.type === "start-when" && edge.offset !== undefined && !hasMeasure(edge.offset, "time"))
          at(n, `start-when offset ${edge.offset} is not a duration`);
      }
    }
    for (const [k, b] of bindingsOf(n)) {
      if (b.from && !ids.has(nodeOfRef(b.from))) at(n, `bind ${k} from unknown node ${b.from}`);
      if (!b.from && !b.product) at(n, `bind ${k} needs 'from' or 'product'`);
    }
    if (n.kind !== "choice" && issue !== undefined) at(n, issue);
    if (n.kind === "input" && n.open && n.qty) at(n, "open inputs take their quantity from the parent's bind");
  }
  return { issues, ids, badNodes: nodes.flatMap((node, i) => (badNodes.has(node) ? [i] : [])) };
}

/**
 * Stable topological order (source order among ready nodes). Throws on cycles.
 * @experimental
 */
export function topoOrder<T extends { id: string }>(
  nodes: readonly T[],
  deps: (n: T) => string[] = (n) => dependencies(n as unknown as Node),
): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const done = new Set<string>();
  const order: T[] = [];
  // Counted by id: a duplicate id is its own issue, not a cycle.
  while (done.size < byId.size) {
    const next = nodes.find((n) => !done.has(n.id) && deps(n).every((d) => done.has(d) || !byId.has(d)));
    if (!next)
      throw new Error(
        `cycle among ${nodes
          .filter((n) => !done.has(n.id))
          .map((n) => n.id)
          .join(", ")}`,
      );
    done.add(next.id);
    order.push(next);
  }
  return order;
}

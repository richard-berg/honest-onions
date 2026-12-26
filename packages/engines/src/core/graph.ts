import {
  type Implementation,
  type InItem,
  type Interjection,
  type MeasureKey,
  type Node,
  type OpNode,
  type Rational,
  type StorageEntry,
  ZERO,
  add,
  cmp,
  measureKey,
  parseQuantity,
  parseRate,
  termToBase,
} from "@honestonions/recipe-schema";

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

/** @experimental */
export function dependencies(node: Node): string[] {
  const deps: string[] = [];
  if ("in" in node && node.in) deps.push(...node.in.map((i) => nodeOfRef(refOf(i))));
  if (node.kind === "op" && node.after) deps.push(...node.after);
  if (node.kind === "op")
    deps.push(...(node.control ?? []).flatMap((edge) => (edge.type === "start-when" ? [edge.from] : [])));
  const binds =
    node.kind === "use"
      ? [node.bind]
      : node.kind === "choice"
        ? Object.values(node.options).map((o) => ("bind" in o ? o.bind : undefined))
        : [];
  for (const b of binds.flatMap((x) => Object.values(x ?? {}))) if (b.from) deps.push(nodeOfRef(b.from));
  return deps;
}

/**
 * Missing outputs, invalid quantity defaults and recipe graph cycles that prevent expansion.
 * @experimental
 */
export function unusableRecipe(impl: Implementation): {
  missingOutputs: string[];
  badDefaults: { name: string; value: string }[];
  cycle: string | undefined;
  issues: string[];
} {
  const { outputIssues, paramAndCycleIssues, ...problems } = recipeChecks(impl);
  return { ...problems, issues: [...outputIssues, ...paramAndCycleIssues] };
}

/** Keep the two groups separate so graphIssues can report node and reference issues between them. */
function recipeChecks(impl: Implementation) {
  const { id: scope } = impl;
  const missingOutputs: string[] = [];
  for (const { port } of impl.produces) if (!Object.hasOwn(impl.outputs, port)) missingOutputs.push(port);
  const outputIssues = missingOutputs.map((port) => `${scope}: produces port ${port} has no output`);
  const badDefaults: { name: string; value: string }[] = [];
  for (const [name, p] of Object.entries(impl.params)) {
    if (p.kind === "state") continue;
    try {
      parseQuantity(p.default);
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
  return { missingOutputs, badDefaults, cycle, outputIssues, paramAndCycleIssues };
}

/**
 * Structural problems in one Implementation: dangling references, unknown slots and params, cycles.
 * @experimental
 */
export function graphIssues(impl: Implementation): string[] {
  const { nodes, id: scope } = impl;
  const outputs = Object.entries(impl.outputs).map(([port, out]) => [`output ${port}`, out.from] as const);
  const { outputIssues, badDefaults, paramAndCycleIssues } = recipeChecks(impl);
  const issues: string[] = [];
  const at = (n: Node, msg: string) => issues.push(`${scope}/${n.id}: ${msg}`);
  const ids = new Map<string, Node>();
  for (const n of nodes) {
    if (ids.has(n.id)) at(n, "duplicate node id");
    ids.set(n.id, n);
  }
  const slots = new Set(Object.keys(impl.equipment ?? {}));
  const params = impl.params;
  const badParams = new Set(badDefaults.map(({ name }) => name));
  const paramUnits = new Set(
    Object.entries(params).flatMap(([name, p]) =>
      p.kind === "state" || badParams.has(name) ? [] : parseQuantity(p.default).terms.map((t) => t.unit),
    ),
  );
  const rateOk = (n: Node, q: string | undefined) => {
    const r = q === undefined ? undefined : parseRate(q);
    if (r && !paramUnits.has(r.per)) at(n, `${q}: no param counted in ${r.per}`);
  };
  for (const n of nodes) {
    if (n.kind === "input" || n.kind === "use") rateOk(n, n.qty);
    if (n.kind === "choice") for (const o of Object.values(n.options)) rateOk(n, o.qty);
    if ("in" in n)
      for (const i of n.in ?? []) {
        if (typeof i === "string") continue;
        rateOk(n, i.qty);
        if (i.interject === undefined) continue;
        if (n.kind !== "op") at(n, "only an op's input can interject");
        else for (const m of interjectionIssues(i.interject, n)) at(n, m);
      }
    if (n.kind === "use" || n.kind === "choice") {
      const binds =
        n.kind === "use" ? [n.bind] : Object.values(n.options).map((o) => ("bind" in o ? o.bind : undefined));
      for (const b of binds.flatMap((x) => Object.values(x ?? {}))) rateOk(n, b.qty);
    }
  }
  for (const n of nodes) {
    const bindSources = new Set(
      (n.kind === "use"
        ? [n.bind]
        : n.kind === "choice"
          ? Object.values(n.options).map((o) => ("bind" in o ? o.bind : undefined))
          : []
      ).flatMap((x) => Object.values(x ?? {}).flatMap((b) => (b.from ? [nodeOfRef(b.from)] : []))),
    );
    for (const d of dependencies(n))
      if (!ids.has(d) && !bindSources.has(d)) at(n, `unknown dependency ${JSON.stringify(d)}`);
    if (n.kind === "choice" && !Object.hasOwn(n.options, n.default))
      at(n, `default ${JSON.stringify(n.default)} is not an option`);
    if (n.kind === "op") {
      const duration = n.time?.duration;
      for (const m of [...attentionIssues(n.time), ...durationIssues(duration), ...storageAttentionIssues(n.storage)])
        at(n, m);
      const by = typeof duration === "string" ? undefined : duration?.["by"];
      if (by !== undefined && params[by]?.kind !== "state") at(n, `duration by non-state param ${by}`);
      for (const s of n.uses ?? []) if (!slots.has(s)) at(n, `unknown equipment slot ${JSON.stringify(s)}`);
      for (const k of Object.keys(n.when ?? {}))
        if (params[k]?.kind !== "state") at(n, `'when' on non-state param ${k}`);
      for (const edge of n.control ?? []) {
        const ref = edge.type === "start-when" ? edge.from : edge.with;
        const target = ids.get(ref);
        if (!target) at(n, `unknown control edge target ${JSON.stringify(ref)}`);
        else if (target.kind !== "op") at(n, `control edge target ${JSON.stringify(ref)} is not an op`);
        if (edge.type === "start-when" && edge.offset !== undefined && !hasMeasure(edge.offset, "time"))
          at(n, `start-when offset ${edge.offset} is not a duration`);
      }
    }
    if (n.kind === "use" || n.kind === "choice") {
      const binds =
        n.kind === "use" ? [n.bind] : Object.values(n.options).map((o) => ("bind" in o ? o.bind : undefined));
      for (const [k, b] of binds.flatMap((x) => Object.entries(x ?? {}))) {
        if (b.from && !ids.has(nodeOfRef(b.from))) at(n, `bind ${k} from unknown node ${b.from}`);
        if (!b.from && !b.product) at(n, `bind ${k} needs 'from' or 'product'`);
      }
    }
    if ((n.kind === "input" || n.kind === "use") && typeof n.qty === "string" && n.qty.startsWith("$")) {
      const param = params[n.qty.slice(1)];
      if (!param) at(n, `unknown param ${n.qty}`);
      else if (param.kind === "state") at(n, `state param ${n.qty} is not a quantity`);
    }
    if (n.kind === "input" && n.open && n.qty) at(n, "open inputs take their quantity from the parent's bind");
  }
  for (const [label, from] of outputs) {
    if (!ids.has(nodeOfRef(from))) issues.push(`${scope}: ${label} from unknown node ${from}`);
  }
  for (const [port, out] of Object.entries(impl.outputs)) {
    for (const m of storageAttentionIssues(out.storage)) issues.push(`${scope}: output ${port} ${m}`);
  }
  return [...outputIssues, ...issues, ...paramAndCycleIssues];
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

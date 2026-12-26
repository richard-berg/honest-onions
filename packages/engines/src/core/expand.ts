import {
  type Implementation,
  type InItem,
  type InputNode,
  type Node,
  type Pin,
  type Quantity,
  type Rational,
  type UseNode,
  ONE,
  ZERO,
  add,
  ceil,
  cmp,
  compareQuantities,
  convertQuantity,
  displayQuantity,
  displayRational,
  formatQuantity,
  parseQuantity,
  parseRate,
  quantityRatio,
  scaleQuantity,
  sub,
} from "@honestonions/recipe-schema";
import { roundToCount } from "./amounts.ts";
import { type Library, conversionsOf, pinLabel, portFor } from "./library.ts";
import { nodeOfRef, refOf, topoOrder } from "./graph.ts";
import { compareCodeUnits } from "./order.ts";

/**
 * A user's saved preferences. They only pick among options a recipe offers.
 * @experimental
 */
export interface Preferences {
  /** "<implementation>/<node>" -> option key, or "include"/"omit" for an optional node. */
  readonly choices?: Readonly<Record<string, string>>;
  /** Product id -> pin label ("buy" or an Implementation id), matched against choice options that are uses. */
  readonly pins?: Readonly<Record<string, string>>;
}

/** @experimental */
export interface ExpandOptions {
  /** Root param overrides: a state value or a canonical quantity. */
  readonly params?: Readonly<Record<string, string>>;
  /** Product id -> Implementation id, or "buy": an author's what-if that replaces the pin everywhere. */
  readonly select?: Readonly<Record<string, string>>;
  /** The cook's picks: node path -> option key, or "include"/"omit" for an optional node. */
  readonly choose?: Readonly<Record<string, string>>;
  /** The cook includes every optional node not otherwise decided. */
  readonly includeOptional?: boolean;
  readonly prefs?: Preferences;
  /**
   * Makes each sub-recipe only as large as the meal draws: a use's `step` is ignored, and a demand under
   * the child's `applies.min` is made at that minimum. The child's own param `step` still applies.
   */
  readonly trim?: boolean;
}

/**
 * Who resolved a decision: a parent recipe's `choose`, the cook, a saved preference, or the author's default.
 * @experimental
 */
export type DecidedBy = "parent" | "cook" | "preference" | "default";

/** @experimental */
export interface Decision {
  readonly path: string;
  readonly impl: string;
  readonly options: readonly string[];
  readonly option: string;
  readonly by: DecidedBy;
  /** Several options matched the preferences; the default stood, and the cook should be asked. */
  readonly ambiguous?: boolean;
}

/** @experimental */
export interface XEdge {
  readonly from: string;
  readonly qty?: Quantity | "remainder";
  readonly asNeeded?: boolean;
  /** The state the food must be in when the consuming step starts; never scaled. */
  readonly requires?: Extract<InItem, { from: string }>["requires"];
  readonly interject?: Extract<InItem, { from: string }>["interject"];
}

/** @experimental */
export type XControlEdge =
  | {
      readonly type: "start-when";
      readonly from: string;
      readonly offset?: string | undefined;
      readonly note?: string | undefined;
    }
  | { readonly type: "finish-together"; readonly with: string };

/** @experimental */
export interface XNode {
  readonly path: string;
  readonly impl: string;
  readonly node: Node;
  readonly product?: string;
  readonly factor: Rational;
  readonly state: Readonly<Record<string, string>>;
  /** On a split batch's continuing step: the lower state the food has already reached. */
  reached?: Readonly<Record<string, string>>;
  qty?: Quantity;
  /** The source's other measure at the input's scale, before rounding to whole counts. */
  equivalent?: { qty: Quantity; measured?: InputNode["measured"] };
  /** The exact scaled amount, where `qty` was rounded to a whole count (the Product's `round_to`). */
  exact?: Quantity;
  option?: string;
  /** Open input fed by an edge from the parent, so it is not bought separately. */
  boundFrom?: string;
  /** A `use` pinned to a purchase: a shopping-list leaf. */
  bought?: boolean;
  /** A `use` whose pinned Implementation can't serve it; bought instead, with an issue. */
  unresolved?: boolean;
  /** A `use` served from a shared batch: this node is its portion. */
  batch?: string;
  inputs: XEdge[];
  after: string[];
  control?: XControlEdge[];
}

/** @experimental */
export interface Selection {
  readonly at: string;
  readonly product: string;
  readonly state: Readonly<Record<string, string>>;
  readonly demand: Quantity;
  readonly measured: "before" | "after";
  /** Pin label: an Implementation id, or "buy" / "buy:<sku>". */
  readonly impl: string;
  /** Replaced by ExpandOptions.select rather than the parent's pin. */
  readonly override: boolean;
  /** The option key, when the use is a choice option. */
  readonly option?: string;
  readonly problems: readonly string[];
  /** What the child makes, in its param units, when whole steps (the child's or the use's) round the demand up. */
  readonly made?: Quantity;
  /** What's left over after the demand, in the demand's units. */
  readonly surplus?: Quantity;
  /** The shared batch this use takes its portion from. */
  readonly batch?: string;
}

/**
 * One sub-recipe made once for several uses: same Implementation, version, port, state, and resolved choices.
 * @experimental
 */
export interface Batch {
  readonly path: string;
  readonly impl: string;
  readonly product: string;
  /** The summed demand in the child's param units, rounded up to whole steps (the child's, or the largest a member's use declares). */
  readonly made: Quantity;
  readonly members: readonly {
    readonly path: string;
    readonly demand: Quantity;
    readonly state: Readonly<Record<string, string>>;
  }[];
}

/** @experimental */
export interface Dropped {
  readonly path: string;
  readonly impl: string;
  readonly node: Node;
  readonly reason: "optional" | "unbound-open-input" | "state-guard" | "state-unused";
}

/** @experimental */
export interface Expansion {
  readonly root: string;
  readonly factor: Rational;
  readonly nodes: readonly XNode[];
  readonly selections: readonly Selection[];
  /** Every choice and optional node, with how it was resolved: the up-front prompts for a Cook. */
  readonly decisions: readonly Decision[];
  readonly batches: readonly Batch[];
  readonly dropped: readonly Dropped[];
  readonly issues: readonly string[];
  /** Things the cook should know that aren't faults: a ratio group that rounding changed. */
  readonly warnings: readonly string[];
  /** Output port -> the expanded node that makes it. */
  readonly outputs: Readonly<Record<string, string>>;
  /** A root param the cook set that whole steps rounded up. */
  readonly rounded?: { readonly param: string; readonly asked: Quantity; readonly made: Quantity };
}

/** A use expanded into its pinned recipe; batching may later merge it with others. */
interface Sub {
  readonly path: string;
  readonly use: UseNode;
  readonly base: XNode;
  readonly parent: Frame;
  readonly child: Implementation;
  readonly port: string;
  readonly demand: Quantity;
  /** The demand in the child's param units, before rounding. */
  readonly measure: Quantity;
  /** The use's `step` in the child's param units. */
  readonly step?: Quantity;
  readonly state: Readonly<Record<string, string>>;
  key?: string | null;
  batch?: string;
  /** The decisions inside this use's own expansion, kept when it joins a batch. */
  inner?: Decision[];
}

type Binding = { from?: string; product?: string; qty?: Quantity | "remainder" };

/** A param keeps its own scale when the cook sets several independently. */
type ScaledAmount = { value: Quantity; factor: Rational; approx: boolean };

interface Frame {
  readonly impl: Implementation;
  readonly prefix: string;
  readonly factor: Rational;
  readonly quantities: ReadonlyMap<string, ScaledAmount>;
  readonly state: Readonly<Record<string, string>>;
  readonly bindings: Readonly<Record<string, Binding>>;
  /** Choices fixed by enclosing recipes, by path relative to this one. */
  readonly fixed: ReadonlyMap<string, string>;
  readonly stack: readonly string[];
  /** The scale factor came through a Product conversion fact. */
  readonly approx: boolean;
}

const MAX_DEPTH = 12;

/**
 * Inlines every `use` with a selected Implementation, scaling each level to the parent's demand.
 * @experimental
 */
export function expand(lib: Library, rootId: string, opts: ExpandOptions = {}): Expansion {
  const root = lib.implementations.get(rootId);
  if (!root) throw new Error(`unknown implementation ${rootId}`);
  if (root.maturity === "L0") {
    return {
      root: rootId,
      factor: ONE,
      nodes: [],
      selections: [],
      decisions: [],
      batches: [],
      dropped: [],
      issues: [`${rootId}: L0 raw imports cannot be expanded or scaled; parse ingredients to reach L1 first`],
      warnings: [],
      outputs: {},
    };
  }
  const issues: string[] = [];
  const nodes: XNode[] = [];
  const dropped: Dropped[] = [];
  const selections: Selection[] = [];
  const decisions: Decision[] = [];
  const aliases = new Map<string, string>();
  /** Each expanded use's child outputs, so a parent can draw a byproduct port as "use.port". */
  const usePorts = new Map<string, { prefix: string; outputs: Implementation["outputs"] }>();
  let subs: Sub[] = [];
  const batches = new Map<string, Batch>();

  const rootParams = initParams(root, opts.params ?? {}, issues);
  visit({
    impl: root,
    prefix: "",
    factor: rootParams.factor,
    quantities: rootParams.quantities,
    state: rootParams.state,
    bindings: {},
    fixed: new Map(),
    stack: [root.id],
    approx: false,
  });
  batchShared();

  const present = new Set(nodes.map((n) => n.path));
  const nodeOf = (ref: string) => (present.has(ref) ? ref : ref.slice(0, ref.lastIndexOf(".")));
  const resolve = (ref: string): string | undefined => {
    let cur = ref;
    for (let hops = 0; hops < 64; hops++) {
      const node = cur.includes(".") ? cur.slice(0, cur.lastIndexOf(".")) : cur;
      const use = node !== cur ? usePorts.get(node) : undefined;
      if (use) {
        const out = use.outputs[cur.slice(node.length + 1)];
        if (!out) {
          issues.push(`${ref}: the sub-recipe has no output ${cur.slice(node.length + 1)}`);
          return undefined;
        }
        cur = `${use.prefix}/${out.from}`;
        continue;
      }
      const next = aliases.get(node);
      if (next === undefined) return present.has(node) ? cur : undefined;
      cur = next;
    }
    issues.push(`alias loop at ${ref}`);
    return undefined;
  };
  for (const n of nodes) {
    n.inputs = n.inputs.flatMap((e) => {
      const from = resolve(e.from);
      return from === undefined ? [] : [{ ...e, from }];
    });
    n.after = n.after.flatMap((a) => {
      const path = resolve(a);
      return path === undefined ? [] : [nodeOf(path)];
    });
    if (n.control) {
      n.control = n.control.flatMap((edge): XControlEdge[] => {
        if (edge.type === "start-when") {
          const from = resolve(edge.from);
          return from === undefined ? [] : [{ ...edge, from: nodeOf(from) }];
        }
        const withPath = resolve(edge.with);
        return withPath === undefined ? [] : [{ ...edge, with: nodeOf(withPath) }];
      });
    }
  }
  const byPath = new Map(nodes.map((n) => [n.path, n]));
  const depsOf = (n: XNode) => [
    ...n.inputs.map((e) => nodeOf(e.from)),
    ...n.after,
    ...(n.control ?? []).flatMap((edge) => (edge.type === "start-when" ? [nodeOf(edge.from)] : [])),
  ];
  // Depth-first from each output, so each sub-recipe lands just before its consumer.
  const seq: XNode[] = [];
  const seen = new Set<string>();
  const dfs = (path: string) => {
    const n = byPath.get(path);
    if (!n || seen.has(path)) return;
    seen.add(path);
    for (const d of depsOf(n)) dfs(d);
    seq.push(n);
  };
  const outputs: Record<string, string> = {};
  for (const { port } of root.produces) {
    const out = resolve(root.outputs[port]!.from);
    if (out) dfs((outputs[port] = nodeOf(out)));
  }
  for (const n of nodes) dfs(n.path);
  dropStateUnused();
  const ordered = topoOrder(
    seq.map((n) => ({ ...n, id: n.path })),
    (n) => depsOf(n),
  ).map(({ id: _id, ...n }) => n);
  const rounded = rootParams.rounded ? { rounded: rootParams.rounded } : {};
  return {
    root: rootId,
    factor: rootParams.factor,
    nodes: ordered,
    selections,
    decisions,
    batches: [...batches.values()],
    dropped,
    issues,
    warnings: ratioWarnings(ordered),
    outputs,
    ...rounded,
  };

  /**
   * Drops an input whose only consumers are ops a state guard skipped: nothing left draws it and no
   * output comes from it, so it isn't bought. An optional input, left out or included, is reported
   * as state-unused rather than optional.
   */
  function dropStateUnused(): void {
    const guarded = new Set<string>();
    for (const d of dropped) {
      if (d.reason !== "state-guard" || d.node.kind !== "op" || !d.node.in) continue;
      const prefix = d.path.slice(0, d.path.length - d.node.id.length);
      for (const item of d.node.in) guarded.add(prefix + refOf(item));
    }
    if (!guarded.size) return;
    // What the remaining nodes still draw, and what an output comes from, keeps its input.
    const drawn = new Set(nodes.flatMap((n) => depsOf(n)));
    const produced = new Set(Object.values(outputs));
    const gone = new Set<string>();
    for (const path of guarded) {
      if (drawn.has(nodeOfRef(path)) || produced.has(path)) continue;
      const at = nodes.findIndex((n) => n.path === path && n.node.kind === "input");
      const node = at < 0 ? undefined : nodes.splice(at, 1)[0];
      if (node) {
        dropped.push({ path, impl: node.impl, node: node.node, reason: "state-unused" });
        gone.add(path);
        continue;
      }
      const left = dropped.find((d) => d.path === path && d.reason === "optional" && d.node.kind === "input");
      if (left) dropped[dropped.indexOf(left)] = { ...left, reason: "state-unused" };
    }
    if (gone.size) seq.splice(0, seq.length, ...seq.filter((n) => !gone.has(n.path)));
  }

  /** The batch key of a use: same recipe, version, port, measure, state (but for one progressive state it can be split along), and resolved choices; null if it binds parent inputs. */
  function keyOf(s: Sub): string | null {
    if (Object.keys(s.use.bind ?? {}).length) return null;
    const inner = decisions
      .filter((d) => d.path.startsWith(`${s.path}/`))
      .map((d) => `${d.path.slice(s.path.length + 1)}=${d.option}`)
      .sort();
    const version = "implementation" in s.use.select ? (s.use.select.version ?? "") : "";
    const loose = splitKey(s);
    const state = Object.entries(s.state)
      .filter(([k]) => k !== loose)
      .sort();
    return JSON.stringify([s.child.id, version, s.port, s.use.measured, state, loose ?? "", inner]);
  }

  /** The one progressive state a batch may be split along: exactly one op of the child depends on it. */
  function splitKey(s: Sub): string | undefined {
    const keys = Object.keys(s.state).filter((k) => lib.products.get(s.use.product)?.state?.[k]?.progressive);
    if (keys.length !== 1) return undefined;
    const [k] = keys as [string];
    return dependentOps(s.child, k).length === 1 ? k : undefined;
  }

  function dependentOps(impl: Implementation, key: string) {
    const names = Object.entries(impl.params)
      .filter(([n, p]) => p.kind === "state" && stateKey(n, p.of) === key)
      .map(([n]) => n);
    return impl.nodes.filter(
      (n): n is Extract<Node, { kind: "op" }> =>
        n.kind === "op" &&
        names.some(
          (p) =>
            (n.when && p in n.when) ||
            (typeof n.time?.duration === "object" && n.time.duration["by"] === p) ||
            n.text.includes(`{${p}}`) ||
            JSON.stringify(n.time?.endpoint ?? {}).includes(`{${p}}`),
        ),
    );
  }

  /**
   * Splits a batch made to its highest state: each lower state's share comes out where the one
   * state-dependent op reaches it (a copy of that op at the lower state), and the rest carries on.
   */
  function split(name: string, group: Sub[], key: string, top: string): void {
    const { child, use } = group[0]!;
    const values = lib.products.get(use.product)!.state![key]!.values;
    const out = `${name}/${child.outputs[group[0]!.port]!.from}`;
    const portion = (s: Sub, from: string) =>
      (nodes.find((n) => n.path === s.path)!.inputs = [{ from, qty: s.demand }]);
    for (const s of group) if (s.state[key] === top) portion(s, out);
    const levels = [...new Set(group.map((s) => s.state[key]!))]
      .filter((v) => v !== top)
      .sort((a, b) => values.indexOf(a) - values.indexOf(b));
    const [op] = dependentOps(child, key);
    const d = op && nodes.find((n) => n.path === `${name}/${op.id}`);
    if (!op || !d) return;
    const pname = Object.entries(child.params).find(([n, p]) => p.kind === "state" && stateKey(n, p.of) === key)![0];
    let cur = d.inputs;
    // The batch goes on only once the earlier shares are out.
    const taken: string[] = [];
    let reached: Record<string, string> | undefined;
    for (const v of levels) {
      const active = !op.when?.[pname] || ([] as string[]).concat(op.when[pname]).includes(v);
      let from = cur[0]!.from;
      if (active) {
        const at: XNode = {
          ...d,
          path: `${d.path}@${v}`,
          state: { ...d.state, [pname]: v },
          inputs: cur,
          after: [...d.after, ...taken],
          ...(reached ? { reached } : {}),
        };
        nodes.push(at);
        reached = { [pname]: v };
        from = at.path;
        cur = [{ from: at.path, qty: "remainder" }];
      } else cur = cur.map((e) => ({ ...e, qty: "remainder" }));
      for (const s of group) {
        if (s.state[key] !== v) continue;
        portion(s, from);
        taken.push(s.path);
      }
    }
    d.inputs = cur;
    d.after = [...d.after, ...taken];
    if (reached) d.reached = reached;
  }

  /** Removes everything expanded under `prefix` (a use's or a batch's path). */
  function prune(prefix: string): void {
    const under = (p: string) => p.startsWith(`${prefix}/`);
    const keep = <T>(list: T[], at: (x: T) => string) =>
      list.splice(0, list.length, ...list.filter((x) => !under(at(x))));
    keep(nodes, (n) => n.path);
    keep(selections, (s) => s.at);
    keep(decisions, (d) => d.path);
    keep(dropped, (d) => d.path);
    keep(issues, (i) => i);
    subs = subs.filter((s) => !under(s.path));
    for (const k of [...aliases.keys()]) if (under(k)) aliases.delete(k);
    for (const k of [...usePorts.keys()]) if (under(k)) usePorts.delete(k);
  }

  /**
   * Makes a sub-recipe once for every use with the same batch key: one expansion at the summed
   * demand, and a portion node per use. The cook can keep them separate (`batch:<impl>=separate`).
   */
  function batchShared(): void {
    const names = new Map<string, string>();
    const separate = new Set<string>();
    const depth = (p: string) => p.split("/").length;
    for (let round = 0; round < 100; round++) {
      for (const s of subs) if (s.key === undefined) s.key = keyOf(s);
      const groups = new Map<string, Sub[]>();
      for (const s of subs) if (s.key && !separate.has(s.key)) groups.set(s.key, [...(groups.get(s.key) ?? []), s]);
      for (const key of names.keys()) if (!groups.has(key) && !separate.has(key)) groups.set(key, []);
      const changed = [...groups.entries()]
        .filter(([key, g]) => {
          const name = names.get(key);
          const current = name ? (batches.get(name)?.members.map((m) => m.path) ?? []) : [];
          return g.length > 1 ? g.map((s) => s.path).join("|") !== current.join("|") : current.length > 0;
        })
        .sort(
          ([, a], [, b]) => Math.max(0, ...a.map((s) => depth(s.path))) - Math.max(0, ...b.map((s) => depth(s.path))),
        );
      const next = changed[0];
      if (!next) return;
      const [key, group] = next;
      let name = names.get(key);
      if (name !== undefined && group.length < 2) {
        names.delete(key);
        decisions.splice(
          decisions.findIndex((d) => d.path === name),
          1,
        );
        dissolve(name, group[0]);
        continue;
      }
      if (name === undefined) {
        const stem = `batch:${group[0]!.child.id}`;
        const taken = new Set(names.values());
        name = stem;
        for (let i = 2; taken.has(name); i++) name = `${stem}-${i}`;
        names.set(key, name);
        const pick = opts.choose?.[name];
        if (pick !== undefined && pick !== "together" && pick !== "separate")
          issues.push(`${name}: unknown option ${pick}`);
        const option = pick === "separate" ? "separate" : "together";
        decisions.push({
          path: name,
          impl: rootId,
          options: ["together", "separate"],
          option,
          by: pick === option ? "cook" : "default",
        });
        if (option === "separate") {
          separate.add(key);
          continue;
        }
      }
      rebuild(name, group);
    }
    issues.push("batching did not settle");
  }

  /** Removes a batch's own expansion and selection. */
  function unbatch(name: string): void {
    prune(name);
    issues.splice(0, issues.length, ...issues.filter((i) => !i.startsWith(`${name}: `)));
    selections.splice(0, selections.length, ...selections.filter((s) => s.at !== name));
    batches.delete(name);
  }

  /** A batch left with one use (or none) dissolves: that use expands on its own again. */
  function dissolve(name: string, s: Sub | undefined): void {
    unbatch(name);
    if (s?.batch !== name) return;
    nodes.splice(
      nodes.findIndex((n) => n.path === s.path),
      1,
    );
    selections.splice(
      selections.findIndex((x) => x.at === s.path),
      1,
    );
    subs = subs.filter((x) => x !== s);
    expandUse(s.use, s.path, s.parent, s.base);
  }

  function rebuild(name: string, group: Sub[]): void {
    unbatch(name);
    const [first] = group as [Sub, ...Sub[]];
    for (const s of group) {
      if (s.batch === name) continue;
      s.inner = decisions.filter((d) => d.path.startsWith(`${s.path}/`));
      prune(s.path);
      issues.splice(0, issues.length, ...issues.filter((i) => !i.startsWith(`${s.path}: `)));
      const at = selections.findIndex((x) => x.at === s.path);
      // The batch reports what is made and left over; a member keeps only its own demand.
      const { made: _made, surplus: _surplus, ...own } = selections[at]!;
      selections[at] = { ...own, problems: [], batch: name };
      aliases.delete(s.path);
      usePorts.set(s.path, { prefix: name, outputs: s.child.outputs });
      nodes.push({
        ...s.base,
        product: s.use.product,
        qty: s.demand,
        batch: name,
        inputs: [{ from: `${name}/${s.child.outputs[s.port]!.from}`, qty: s.demand }],
      });
      s.batch = name;
    }
    const { child, use } = first;
    const loose = splitKey(first);
    const values = loose ? lib.products.get(use.product)!.state![loose]!.values : [];
    const top = loose
      ? group.map((s) => s.state[loose]!).sort((a, b) => values.indexOf(b) - values.indexOf(a))[0]!
      : undefined;
    const state = loose ? { ...first.state, [loose]: top! } : first.state;
    const param = parseQuantity(demandParam(child, use.measured)![1].default);
    const sum = group.reduce((acc, s) => add(acc, quantityRatio(s.measure, param)!), ZERO);
    const measure = scaled(
      param,
      sum,
      group.some((s) => s.measure.terms[0]!.approx),
    );
    // The batch is at least the largest member's minimum.
    // Whole batches of the largest step a member's use declares: ceil(summed demand / step).
    const step = group
      .map((s) => s.step)
      .filter((q) => q !== undefined)
      .sort((a, b) => compareQuantities(b, a)!)[0];
    const make = step ? roundUp(measure, step) : measure;
    const problems = check(child, use, make, { ...state }, first.parent);
    const sel: Selection = {
      at: name,
      product: use.product,
      state,
      demand: measure,
      measured: use.measured,
      impl: child.id,
      override: false,
      problems: problems.map((p) => p.text),
    };
    const at = selections.push(sel) - 1;
    for (const p of problems) issues.push(`${name}: ${child.id}: ${p.text}`);
    const fixed = new Map((first.inner ?? []).map((d) => [d.path.slice(first.path.length + 1), d.option]));
    const made =
      expandChild(
        child,
        use.measured,
        make,
        make,
        { ...state },
        name,
        {},
        fixed,
        [...first.parent.stack, child.id],
        first.parent.approx,
      ) ?? (make !== measure ? make : undefined);
    if (made) {
      const surplus = minus(made, measure);
      selections[at] = { ...sel, made, ...(surplus ? { surplus } : {}) };
    }
    // The batch reproduces the first use's decisions; keep who made them.
    for (const [i, d] of decisions.entries()) {
      if (!d.path.startsWith(`${name}/`)) continue;
      const orig = first.inner?.find((o) => o.path === `${first.path}/${d.path.slice(name.length + 1)}`);
      if (orig) decisions[i] = { ...d, by: orig.by, ...(orig.ambiguous ? { ambiguous: true } : {}) };
    }
    if (loose) split(name, group, loose, top!);
    batches.set(name, {
      path: name,
      impl: child.id,
      product: use.product,
      made: made ?? measure,
      members: group.map((s) => ({ path: s.path, demand: s.demand, state: s.state })),
    });
  }

  /** Parent's fix, then the cook's pick, then a saved preference, then the author's default. */
  function decide(
    f: Frame,
    node: Node,
    path: string,
    options: string[],
    fallback: string,
    cookAll?: string,
  ): string | undefined {
    const record = (option: string, by: DecidedBy, ambiguous = false) => {
      decisions.push({ path, impl: f.impl.id, options, option, by, ...(ambiguous ? { ambiguous } : {}) });
      return option;
    };
    const fixed = f.fixed.get(node.id);
    const cook = opts.choose?.[path] ?? cookAll;
    for (const o of [fixed, cook]) {
      if (o !== undefined && !options.includes(o)) {
        issues.push(`${path}: unknown option ${o}`);
        return undefined;
      }
    }
    if (fixed !== undefined) {
      if (opts.choose?.[path] !== undefined && opts.choose[path] !== fixed)
        issues.push(`${path}: the parent recipe fixed ${fixed}; the cook's ${opts.choose[path]} is ignored`);
      return record(fixed, "parent");
    }
    if (cook !== undefined) return record(cook, "cook");
    const pref = opts.prefs?.choices?.[`${f.impl.id}/${node.id}`];
    if (pref !== undefined && options.includes(pref)) return record(pref, "preference");
    if (node.kind === "choice" && opts.prefs?.pins) {
      const pins = opts.prefs.pins;
      const matches = options.filter((k) => {
        const o = node.options[k]!;
        return "select" in o && pins[o.product] === pinLabel(o.select);
      });
      if (matches.length === 1) return record(matches[0]!, "preference");
      if (matches.length > 1) return record(fallback, "default", true);
    }
    return record(fallback, "default");
  }

  /** An optional node is a yes/no decision; true when it is left out. */
  function omitted(f: Frame, node: Node, path: string): boolean {
    if (!node.optional || (node.kind === "input" && node.open)) return false;
    const d = decide(f, node, path, ["omit", "include"], "omit", opts.includeOptional ? "include" : undefined);
    if (d === "include") return false;
    dropped.push({ path, impl: f.impl.id, node, reason: "optional" });
    return true;
  }

  function visit(f: Frame): void {
    const { impl, prefix } = f;
    for (const node of impl.nodes) {
      const path = prefix + node.id;
      const base = {
        path,
        impl: impl.id,
        node,
        factor: f.factor,
        state: f.state,
        inputs: "in" in node && node.in ? node.in.map((i) => edge(i, f)) : [],
        after: node.kind === "op" ? (node.after ?? []).map((a) => prefix + a) : [],
        ...(node.kind === "op" && node.control
          ? {
              control: node.control.map((edge): XControlEdge =>
                edge.type === "start-when"
                  ? { ...edge, from: prefix + edge.from }
                  : { ...edge, with: prefix + edge.with },
              ),
            }
          : {}),
      };
      switch (node.kind) {
        case "input": {
          if (omitted(f, node, path)) continue;
          if (node.open) {
            const b = f.bindings[node.id];
            if (!b) {
              dropped.push({ path, impl: impl.id, node, reason: "unbound-open-input" });
              continue;
            }
            const xn: XNode = { ...base, product: b.product ?? node.product };
            if (b.from) {
              xn.boundFrom = b.from;
              xn.inputs = [{ from: b.from, ...(b.qty ? { qty: b.qty } : {}) }];
            } else if (b.qty && b.qty !== "remainder") use(xn, b.qty);
            nodes.push(xn);
            continue;
          }
          const xn: XNode = { ...base, product: node.product };
          const fixed = node.scaling === "fixed";
          const amount = node.qty ? resolveQty(node.qty, f, fixed) : undefined;
          if (amount) use(xn, amount.value);
          if (node.equivalent) {
            const other = node.equivalent.qty;
            xn.equivalent = {
              ...node.equivalent,
              qty: amount ? scaled(parseQuantity(other), amount.factor, amount.approx) : qty(other, f, fixed),
            };
          }
          nodes.push(xn);
          continue;
        }
        case "choice": {
          if (omitted(f, node, path)) continue;
          const key = decide(f, node, path, Object.keys(node.options), node.default);
          if (key === undefined) continue;
          const option = node.options[key]!;
          if ("select" in option) {
            const use: UseNode = { id: node.id, kind: "use", ...option };
            expandUse(use, path, f, { ...base, node: use, option: key });
            continue;
          }
          const xn: XNode = { ...base, option: key, ...(option.product ? { product: option.product } : {}) };
          if (option.qty) use(xn, qty(option.qty, f, false));
          nodes.push(xn);
          continue;
        }
        case "op": {
          const guard = Object.entries(node.when ?? {}).find(
            ([k, allowed]) => !([] as string[]).concat(allowed).includes(f.state[k] ?? ""),
          );
          if (guard) {
            dropped.push({ path, impl: impl.id, node, reason: "state-guard" });
            const first = node.in?.[0];
            if (first !== undefined) aliases.set(path, prefix + refOf(first));
            continue;
          }
          if (omitted(f, node, path)) {
            const first = node.in?.[0];
            if (first !== undefined) aliases.set(path, prefix + refOf(first));
            continue;
          }
          nodes.push(base);
          continue;
        }
        case "discard":
          nodes.push(base);
          continue;
        case "use":
          if (omitted(f, node, path)) continue;
          expandUse(node, path, f, base);
          continue;
      }
    }
  }

  /** Sets an input's amount, rounded to a whole count where its Product says so. */
  function use(x: XNode, exact: Quantity): void {
    x.qty = x.product === undefined ? exact : roundToCount(lib, x.product, exact);
    if (x.qty !== exact) x.exact = exact;
  }

  /** Of several accepted values, the one made: first in the Product's order (the list is a set, so its own order can't say). */
  function stateMade(product: string, key: string, accepted: string | string[]): string {
    if (!Array.isArray(accepted)) return accepted;
    const order = lib.products.get(product)?.state?.[key]?.values ?? [];
    const rank = (v: string) => (order.includes(v) ? order.indexOf(v) : order.length);
    return accepted.toSorted((a, b) => rank(a) - rank(b) || compareCodeUnits(a, b))[0]!;
  }

  function expandUse(use: UseNode, path: string, f: Frame, base: XNode): void {
    const demand = qty(use.qty, f, false);
    const state: Record<string, string> = Object.fromEntries(
      Object.entries(use.state ?? {}).map(([k, v]) => [k, stateMade(use.product, k, v)]),
    );
    const whatIf = opts.select?.[use.product];
    const pin: Pin = whatIf === undefined ? use.select : whatIf === "buy" ? { buy: {} } : { implementation: whatIf };
    const selection = {
      at: path,
      product: use.product,
      state,
      demand,
      measured: use.measured,
      impl: pinLabel(pin),
      override: pinLabel(pin) !== pinLabel(use.select),
      ...(base.option ? { option: base.option } : {}),
    };
    if ("buy" in pin) {
      const problems = use.measured === "after" ? [] : ["a bought Product is measured as bought (measured: after)"];
      selections.push({ ...selection, problems });
      for (const p of problems) issues.push(`${path}: buy: ${p}`);
      nodes.push({ ...base, product: use.product, qty: demand, bought: true });
      return;
    }
    const implId = pin.implementation;
    const child = lib.implementations.get(implId);
    // "Make at least one recipe": the minimum is in the use's own units and doesn't scale.
    const step = child && stepOf(use, child, demand, path);
    const make = step ? roundUp(demand, step) : demand;
    const problems = !child
      ? [{ text: `unknown implementation ${implId}`, fatal: true }]
      : child.maturity === "L0"
        ? [{ text: `${child.id} is L0 and cannot be used as a sub-recipe`, fatal: true }]
        : check(child, use, make, state, f);
    const sel: Selection = { ...selection, problems: problems.map((p) => p.text) };
    const at = selections.push(sel) - 1;
    for (const p of problems) issues.push(`${path}: ${implId}: ${p.text}`);
    if (!child || problems.some((p) => p.fatal)) {
      nodes.push({ ...base, product: use.product, qty: demand, unresolved: true });
      return;
    }
    const port = portFor(lib, child, use.product)!.port;
    const pdefault = demandParam(child, use.measured)![1].default;
    const measure = inParamUnits(demand, pdefault, use, child, port)!;
    const stepMeasure = step && inParamUnits(step, pdefault, use, child, port);
    const makeMeasure = make === demand ? measure : inParamUnits(make, pdefault, use, child, port)!;
    const bindings: Record<string, Binding> = {};
    for (const [k, b] of Object.entries(use.bind ?? {})) {
      bindings[k] = {
        ...(b.from ? { from: f.prefix + b.from } : {}),
        ...(b.product ? { product: b.product } : {}),
        ...(b.qty ? { qty: b.qty === "remainder" ? "remainder" : qty(b.qty, f, false) } : {}),
      };
    }
    // The outermost recipe's fix wins; keys under this use's id address the child.
    const fixed = new Map(Object.entries(use.choose ?? {}));
    for (const [k, v] of f.fixed) if (k.startsWith(`${use.id}/`)) fixed.set(k.slice(use.id.length + 1), v);
    const made = expandChild(
      child,
      use.measured,
      makeMeasure,
      make,
      state,
      path,
      bindings,
      fixed,
      [...f.stack, child.id],
      f.approx,
    );
    if (made || make !== demand) {
      const back = made ? convertQuantity(made, demand, outputFacts(use, child, port)) : make;
      const surplus = back && minus(back, demand);
      selections[at] = { ...sel, made: made ?? makeMeasure, ...(surplus ? { surplus } : {}) };
    }
    subs.push({
      path,
      use,
      base,
      parent: f,
      child,
      port,
      demand,
      measure,
      ...(stepMeasure ? { step: stepMeasure } : {}),
      state,
    });
    aliases.set(path, `${path}/${child.outputs[port]!.from}`);
    usePorts.set(path, { prefix: path, outputs: child.outputs });
  }

  /** A use's `step` in its demand's units; undefined (with an issue) when the two don't compare. */
  function stepOf(use: UseNode, child: Implementation, demand: Quantity, path: string): Quantity | undefined {
    if (!use.step || opts.trim) return undefined;
    const port = portFor(lib, child, use.product);
    if (!port) return undefined;
    const step = convertQuantity(parseQuantity(use.step), demand, outputFacts(use, child, port.port));
    if (!step) issues.push(`${path}: step ${use.step} not comparable with ${formatQuantity(demand)}`);
    return step;
  }

  /** Visits a pinned child at a demand in its param units; returns what it makes when whole steps round the demand up. */
  function expandChild(
    child: Implementation,
    measured: "before" | "after",
    measure: Quantity,
    shown: Quantity,
    state: Readonly<Record<string, string>>,
    path: string,
    bindings: Readonly<Record<string, Binding>>,
    fixed: ReadonlyMap<string, string>,
    stack: readonly string[],
    approxIn: boolean,
  ): Quantity | undefined {
    const [pname, param] = demandParam(child, measured)!;
    const made = batchMade(child, pname, param, measure);
    const factor = quantityRatio(made, parseQuantity(param.default))!;
    const approx = approxIn || made.terms[0]!.approx;
    const quantities = new Map<string, ScaledAmount>([
      [pname, { value: made === measure ? shown : made, factor, approx }],
    ]);
    const childState: Record<string, string> = {};
    for (const [k, p] of Object.entries(child.params)) {
      if (p.kind === "state") childState[k] = state[stateKey(k, p.of)] ?? p.default;
      else if (k !== pname)
        quantities.set(k, { value: scaled(parseQuantity(p.default), factor, approx), factor, approx });
    }
    visit({ impl: child, prefix: `${path}/`, factor, quantities, state: childState, bindings, fixed, stack, approx });
    return made === measure ? undefined : made;
  }

  /** The parent's demand in the child's param units; only output measures convert, through the child's output facts, then the Product's. */
  function inParamUnits(
    demand: Quantity,
    paramDefault: string,
    use: UseNode,
    child: Implementation,
    port: string,
  ): Quantity | undefined {
    return convertQuantity(demand, parseQuantity(paramDefault), outputFacts(use, child, port));
  }

  /** What a child makes for a demand in its param units: whole steps, and under `trim` at least its `applies.min`. */
  function batchMade(impl: Implementation, pname: string, param: { step?: string | undefined }, measure: Quantity) {
    const min = opts.trim ? impl.applies?.[pname]?.min : undefined;
    const floor = min === undefined ? undefined : parseQuantity(min);
    const least = floor && (compareQuantities(measure, floor) ?? 0) < 0 ? floor : measure;
    return param.step ? roundUp(least, parseQuantity(param.step)) : least;
  }

  function outputFacts(use: UseNode, child: Implementation, port: string) {
    const made = child.produces.find((p) => p.port === port)!.product;
    return use.measured === "after" ? [...(child.outputs[port]?.conversions ?? []), ...conversionsOf(lib, made)] : [];
  }

  /** Why the pinned Implementation can't serve this use. Fatal problems leave the use unexpanded (bought). */
  function check(
    impl: Implementation,
    use: UseNode,
    demand: Quantity,
    state: Record<string, string>,
    f: Frame,
  ): { text: string; fatal: boolean }[] {
    const fatal = (text: string) => [{ text, fatal: true }];
    const port = portFor(lib, impl, use.product);
    if (!port) return fatal(`does not produce ${use.product}`);
    if (f.stack.includes(impl.id)) return fatal("cycle");
    if (f.stack.length >= MAX_DEPTH) return fatal("too deep");
    const dp = demandParam(impl, use.measured);
    if (!dp) return fatal(`no param measuring the ${use.measured === "before" ? "input" : "output"}`);
    const [pname, param] = dp;
    const measure = inParamUnits(demand, param.default, use, impl, port.port);
    if (!measure) return fatal(`demand ${formatQuantity(demand)} not comparable with ${pname} ${param.default}`);
    for (const [k, v] of Object.entries(state)) {
      const sp = Object.entries(impl.params).find(([name, p]) => p.kind === "state" && stateKey(name, p.of) === k);
      if (!sp) return fatal(`cannot make state ${k}=${v}`);
      const values = lib.products.get(use.product)?.state?.[k]?.values;
      if (values && !values.includes(v)) return fatal(`unknown state ${k}=${v}`);
    }
    const bounds = impl.applies?.[pname];
    // Bounds apply to what is made: a demand below the min that the child's whole-batch step rounds up to it is fine (operator, 2026-11-01, #126).
    const made = batchMade(impl, pname, param, measure);
    const makes = made === measure ? "" : ` (makes ${formatQuantity(made)})`;
    return [
      bounds?.min && compareQuantities(made, parseQuantity(bounds.min))! < 0
        ? `${formatQuantity(demand)}${makes} is below its min ${bounds.min}`
        : "",
      bounds?.max && compareQuantities(made, parseQuantity(bounds.max))! > 0
        ? `${formatQuantity(demand)}${makes} is above its max ${bounds.max}`
        : "",
    ]
      .filter(Boolean)
      .map((text) => ({ text, fatal: false }));
  }

  function edge(item: InItem, f: Frame): XEdge {
    if (typeof item === "string") return { from: f.prefix + item };
    // A share ("50 %") is a fraction of whatever the source makes, so it doesn't scale.
    const share = (q: string) => parseQuantity(q).terms.every((t) => t.unit === "%");
    return {
      from: f.prefix + item.from,
      ...(item.qty
        ? {
            qty:
              item.qty === "remainder"
                ? "remainder"
                : qty(item.qty, f, !item.qty.startsWith("$") && !parseRate(item.qty) && share(item.qty)),
          }
        : {}),
      ...(item.as_needed ? { asNeeded: true } : {}),
      ...(item.requires ? { requires: item.requires } : {}),
      ...(item.interject ? { interject: item.interject } : {}),
    };
  }

  function qty(q: string, f: Frame, fixed: boolean): Quantity {
    return resolveQty(q, f, fixed).value;
  }

  function resolveQty(q: string, f: Frame, fixed: boolean): ScaledAmount {
    if (q.startsWith("$")) {
      const v = f.quantities.get(q.slice(1));
      if (!v) throw new Error(`${f.impl.id}: unknown param ${q}`);
      return v;
    }
    const rate = parseRate(q);
    if (rate) {
      const param = [...f.quantities.values()].find(
        ({ value: v }) => v.terms.length === 1 && v.terms[0]!.unit === rate.per,
      );
      const per = param?.value.terms[0];
      if (!param || !per) throw new Error(`${f.impl.id}: no param counted in ${rate.per} for ${q}`);
      // The rate is per unit, but the equivalent describes the recipe at the param's default.
      const approx = f.approx || per.approx;
      return { value: scaled(rate.qty, per.lo, approx), factor: param.factor, approx };
    }
    const parsed = parseQuantity(q);
    return fixed
      ? { value: parsed, factor: ONE, approx: false }
      : { value: scaled(parsed, f.factor, f.approx), factor: f.factor, approx: f.approx };
  }
}

/**
 * One warning per `ratio_group` (per recipe instance) whose ratio changed because a member was rounded:
 * the exact scaled ratio and the ratio of the amounts the cook uses.
 */
function ratioWarnings(nodes: readonly XNode[]): string[] {
  const groups = new Map<string, { id: string; exact: Quantity; used: Quantity }[]>();
  for (const n of nodes) {
    if (n.node.kind !== "input" || !n.node.ratio_group || !n.qty) continue;
    const key = `${n.path.slice(0, n.path.lastIndexOf("/") + 1)}${n.node.ratio_group}`;
    groups.set(key, [...(groups.get(key) ?? []), { id: n.node.id, exact: n.exact ?? n.qty, used: n.qty }]);
  }
  return [...groups]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .flatMap(([key, members]) => {
      const exact = ratioText(members.map((m) => m.exact));
      const used = ratioText(members.map((m) => m.used));
      const ids = members.map((m) => m.id).join(" : ");
      return exact === used ? [] : [`${key}: ratio group ${ids} was ${exact}, now ${used} (rounded to whole counts)`];
    });
}

/** "3:1": each amount over the smallest; the amounts themselves when they don't compare. */
function ratioText(amounts: readonly Quantity[]): string {
  const least = amounts.reduce((a, b) => ((compareQuantities(b, a) ?? 0) < 0 ? b : a));
  const parts = amounts.map((q) => quantityRatio(q, least));
  return parts.every((r) => r !== undefined)
    ? parts.map((r) => displayRational(r)).join(":")
    : amounts.map((q) => displayQuantity(q)).join(" : ");
}

/** a - b in a's unit when both are single terms of one measure and a is bigger; else undefined. */
function minus(a: Quantity, b: Quantity): Quantity | undefined {
  const [x, y] = [a.terms[0]!, b.terms[0]!];
  if (a.terms.length !== 1 || b.terms.length !== 1 || x.unit !== y.unit) return undefined;
  const d = sub(x.lo, y.hi ?? y.lo);
  return cmp(d, ZERO) > 0
    ? { terms: [{ approx: x.approx || y.approx, lo: d, ...(x.unit ? { unit: x.unit } : {}) }] }
    : undefined;
}

/**
 * Every node an output draws on through data edges, shared batches included.
 * @experimental
 */
export function upstream(exp: Expansion, port: string): Set<string> {
  const byPath = new Map(exp.nodes.map((n) => [n.path, n]));
  const nodeOf = (ref: string) => (byPath.has(ref) ? ref : ref.slice(0, ref.lastIndexOf(".")));
  const seen = new Set<string>();
  const todo = exp.outputs[port] ? [exp.outputs[port]] : [];
  for (let p = todo.pop(); p !== undefined; p = todo.pop()) {
    if (seen.has(p)) continue;
    seen.add(p);
    for (const e of byPath.get(p)?.inputs ?? []) todo.push(nodeOf(e.from));
  }
  return seen;
}

/**
 * The node paths an expanded node draws on: the nodes its data edges come from, then its `after` steps.
 * @experimental
 */
export function sourcesOf(x: XNode): string[] {
  return [...x.inputs.map((e) => nodeOfRef(e.from)), ...x.after];
}

/**
 * The nearest ops each node of an expansion draws on, through data and `after` edges and any non-op
 * nodes between (inputs, shared-batch portions, pass-throughs); an op is its own nearest op. Paths
 * come in the order the edges list them, each once.
 * @experimental
 */
export function nearestOps(exp: Expansion): (path: string) => readonly string[] {
  const byPath = new Map(exp.nodes.map((n) => [n.path, n]));
  const memo = new Map<string, readonly string[]>();
  const visit = (path: string, seen: Set<string>): readonly string[] => {
    const n = byPath.get(path);
    if (n?.node.kind === "op") return [path];
    const known = memo.get(path);
    if (known) return known;
    if (seen.has(path)) return [];
    seen.add(path);
    const out = n ? [...new Set(sourcesOf(n).flatMap((p) => visit(p, seen)))] : [];
    memo.set(path, out);
    return out;
  };
  return (path) => visit(path, new Set());
}

/** Rounds up to a whole number of steps (at least one); the same object when it is already whole. */
function roundUp(q: Quantity, step: Quantity): Quantity {
  const r = quantityRatio(q, step);
  if (!r) return q;
  const n = ceil(r);
  if (cmp(n, r) === 0 && cmp(n, ZERO) > 0) return q;
  return scaleQuantity(step, cmp(n, ONE) < 0 ? ONE : n);
}

function scaled(q: Quantity, factor: Rational, approx: boolean): Quantity {
  const s = scaleQuantity(q, factor);
  return approx ? { terms: s.terms.map((t) => ({ ...t, approx: true })) } : s;
}

function stateKey(name: string, of: string | undefined): string {
  return of ? of.slice(of.lastIndexOf(".") + 1) : name;
}

/**
 * The param a parent's demand sets: the recipe's input or output measure, by how the use measures it.
 * @experimental
 */
export function demandParam(impl: Implementation, measured: "before" | "after") {
  const want = measured === "before" ? "input" : "output";
  return Object.entries(impl.params).find(
    ([, p]) => p.kind !== "state" && (p.measures ?? (p.kind === "scale" ? "output" : "input")) === want,
  );
}

function initParams(impl: Implementation, overrides: Readonly<Record<string, string>>, issues: string[]) {
  let factor: Rational = ONE;
  let rounded: { param: string; asked: Quantity; made: Quantity } | undefined;
  const quantities = new Map<string, ScaledAmount>();
  const state: Record<string, string> = {};
  for (const [k, p] of Object.entries(impl.params)) {
    const override = Object.hasOwn(overrides, k) ? overrides[k] : undefined;
    if (p.kind === "state") {
      state[k] = override ?? p.default;
      continue;
    }
    if (override === undefined) continue;
    let q = parseQuantity(override);
    const askedRatio = quantityRatio(q, parseQuantity(p.default));
    if (askedRatio === undefined) {
      issues.push(`param ${k}=${override} not comparable with default ${p.default}`);
      continue;
    }
    if (cmp(askedRatio, ZERO) === 0) {
      issues.push(`param ${k}=${override} is not above zero`);
      continue;
    }
    if (p.step) {
      const made = roundUp(q, parseQuantity(p.step));
      if (made !== q) [rounded, q] = [{ param: k, asked: q, made }, made];
    }
    factor = quantityRatio(q, parseQuantity(p.default)) ?? askedRatio;
    quantities.set(k, { value: q, factor, approx: false });
  }
  for (const [k, p] of Object.entries(impl.params)) {
    if (p.kind === "state" || quantities.has(k)) continue;
    quantities.set(k, { value: scaled(parseQuantity(p.default), factor, false), factor, approx: false });
  }
  for (const name of Object.keys(overrides)) {
    if (!Object.hasOwn(impl.params, name)) issues.push(`unknown param ${name}`);
  }
  return { factor, quantities, state, rounded };
}

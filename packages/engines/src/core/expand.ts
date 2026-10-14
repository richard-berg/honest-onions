import {
  type Implementation,
  type InItem,
  type Node,
  type Pin,
  type Quantity,
  type Rational,
  type UseNode,
  ONE,
  compareQuantities,
  convertQuantity,
  formatQuantity,
  parseQuantity,
  quantityRatio,
  scaleQuantity,
} from "@honestonions/recipe-schema";
import { type Library, conversionsOf, pinLabel, portFor } from "./library.ts";
import { refOf, topoOrder } from "./graph.ts";

/** A user's saved preferences. They only pick among options a recipe offers. */
export interface Preferences {
  /** "<implementation>/<node>" -> option key, or "include"/"omit" for an optional node. */
  readonly choices?: Readonly<Record<string, string>>;
  /** Product id -> pin label ("buy" or an Implementation id), matched against choice options that are uses. */
  readonly pins?: Readonly<Record<string, string>>;
}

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
}

/** Who resolved a decision: a parent recipe's `choose`, the cook, a saved preference, or the author's default. */
export type DecidedBy = "parent" | "cook" | "preference" | "default";

export interface Decision {
  readonly path: string;
  readonly impl: string;
  readonly options: readonly string[];
  readonly option: string;
  readonly by: DecidedBy;
  /** Several options matched the preferences; the default stood, and the cook should be asked. */
  readonly ambiguous?: boolean;
}

export interface XEdge {
  readonly from: string;
  readonly qty?: Quantity | "remainder";
  readonly asNeeded?: boolean;
}

export interface XNode {
  readonly path: string;
  readonly impl: string;
  readonly node: Node;
  readonly product?: string;
  readonly factor: Rational;
  readonly state: Readonly<Record<string, string>>;
  qty?: Quantity;
  option?: string;
  /** Open input fed by an edge from the parent, so it is not bought separately. */
  boundFrom?: string;
  /** A `use` pinned to a purchase: a shopping-list leaf. */
  bought?: boolean;
  /** A `use` whose pinned Implementation can't serve it; bought instead, with an issue. */
  unresolved?: boolean;
  inputs: XEdge[];
  after: string[];
}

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
}

export interface Dropped {
  readonly path: string;
  readonly impl: string;
  readonly node: Node;
  readonly reason: "optional" | "unbound-open-input" | "state-guard";
}

export interface Expansion {
  readonly root: string;
  readonly factor: Rational;
  readonly nodes: readonly XNode[];
  readonly selections: readonly Selection[];
  /** Every choice and optional node, with how it was resolved: the up-front prompts for a Cook. */
  readonly decisions: readonly Decision[];
  readonly dropped: readonly Dropped[];
  readonly issues: readonly string[];
}

type Binding = { from?: string; product?: string; qty?: Quantity | "remainder" };

interface Frame {
  readonly impl: Implementation;
  readonly prefix: string;
  readonly factor: Rational;
  readonly quantities: ReadonlyMap<string, Quantity>;
  readonly state: Readonly<Record<string, string>>;
  readonly bindings: Readonly<Record<string, Binding>>;
  /** Choices fixed by enclosing recipes, by path relative to this one. */
  readonly fixed: ReadonlyMap<string, string>;
  readonly stack: readonly string[];
  /** The scale factor came through a Product conversion fact. */
  readonly approx: boolean;
}

const MAX_DEPTH = 12;

/** Inlines every `use` with a selected Implementation, scaling each level to the parent's demand. */
export function expand(lib: Library, rootId: string, opts: ExpandOptions = {}): Expansion {
  const root = lib.implementations.get(rootId);
  if (!root) throw new Error(`unknown implementation ${rootId}`);
  const issues: string[] = [];
  const nodes: XNode[] = [];
  const dropped: Dropped[] = [];
  const selections: Selection[] = [];
  const decisions: Decision[] = [];
  const aliases = new Map<string, string>();

  const rootParams = initParams(root, opts.params ?? {}, issues);
  visit({ impl: root, prefix: "", factor: rootParams.factor, quantities: rootParams.quantities, state: rootParams.state, bindings: {}, fixed: new Map(), stack: [root.id], approx: false });

  const present = new Set(nodes.map((n) => n.path));
  const resolve = (ref: string): string | undefined => {
    let cur = ref;
    for (let hops = 0; hops < 64; hops++) {
      const node = cur.includes(".") ? cur.slice(0, cur.lastIndexOf(".")) : cur;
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
    n.after = n.after.flatMap((a) => resolve(a) ?? []);
  }
  const nodeOf = (ref: string) => (present.has(ref) ? ref : ref.slice(0, ref.lastIndexOf(".")));
  const byPath = new Map(nodes.map((n) => [n.path, n]));
  const depsOf = (n: XNode) => [...n.inputs.map((e) => nodeOf(e.from)), ...n.after];
  // Depth-first from the final output, so each sub-recipe lands just before its consumer.
  const seq: XNode[] = [];
  const seen = new Set<string>();
  const dfs = (path: string) => {
    const n = byPath.get(path);
    if (!n || seen.has(path)) return;
    seen.add(path);
    for (const d of depsOf(n)) dfs(d);
    seq.push(n);
  };
  const rootPort = root.produces[0]!.port;
  const rootOut = resolve(root.outputs[rootPort]!.from);
  if (rootOut) dfs(nodeOf(rootOut));
  for (const n of nodes) dfs(n.path);
  const ordered = topoOrder(
    seq.map((n) => ({ ...n, id: n.path })),
    (n) => depsOf(n),
  ).map(({ id: _id, ...n }) => n as XNode);
  return { root: rootId, factor: rootParams.factor, nodes: ordered, selections, decisions, dropped, issues };

  /** Parent's fix, then the cook's pick, then a saved preference, then the author's default. */
  function decide(f: Frame, node: Node, path: string, options: string[], fallback: string, cookAll?: string): string | undefined {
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
      if (opts.choose?.[path] !== undefined && opts.choose[path] !== fixed) issues.push(`${path}: the parent recipe fixed ${fixed}; the cook's ${opts.choose[path]} is ignored`);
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
            } else if (b.qty && b.qty !== "remainder") xn.qty = b.qty;
            nodes.push(xn);
            continue;
          }
          const xn: XNode = { ...base, product: node.product };
          if (node.qty) xn.qty = qty(node.qty, f, node.scaling === "fixed");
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
          if (option.qty) xn.qty = scaled(parseQuantity(option.qty), f.factor, f.approx);
          nodes.push(xn);
          continue;
        }
        case "op": {
          const guard = Object.entries(node.when ?? {}).find(([k, allowed]) => !([] as string[]).concat(allowed).includes(f.state[k] ?? ""));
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

  function expandUse(use: UseNode, path: string, f: Frame, base: XNode): void {
    const demand = qty(use.qty, f, false);
    const state: Record<string, string> = Object.fromEntries(
      Object.entries(use.state ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v[0]! : v]),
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
    const problems = child ? check(child, use, demand, state, f) : [{ text: `unknown implementation ${implId}`, fatal: true }];
    selections.push({ ...selection, problems: problems.map((p) => p.text) });
    for (const p of problems) issues.push(`${path}: ${implId}: ${p.text}`);
    if (!child || problems.some((p) => p.fatal)) {
      nodes.push({ ...base, product: use.product, qty: demand, unresolved: true });
      return;
    }
    const [pname, param] = demandParam(child, use.measured)!;
    const port = portFor(lib, child, use.product)!;
    const measure = inParamUnits(demand, param.default, use, child, port.port)!;
    const factor = quantityRatio(measure, parseQuantity(param.default))!;
    const approx = f.approx || measure.terms[0]!.approx;
    const quantities = new Map<string, Quantity>([[pname, demand]]);
    const childState: Record<string, string> = {};
    for (const [k, p] of Object.entries(child.params)) {
      if (p.kind === "state") childState[k] = state[stateKey(k, p.of)] ?? p.default;
      else if (k !== pname) quantities.set(k, scaled(parseQuantity(p.default), factor, approx));
    }
    const bindings: Record<string, Binding> = {};
    for (const [k, b] of Object.entries(use.bind ?? {})) {
      bindings[k] = {
        ...(b.from ? { from: f.prefix + b.from } : {}),
        ...(b.product ? { product: b.product } : {}),
        ...(b.qty ? { qty: b.qty === "remainder" ? "remainder" : scaled(parseQuantity(b.qty), f.factor, f.approx) } : {}),
      };
    }
    // The outermost recipe's fix wins; keys under this use's id address the child.
    const fixed = new Map(Object.entries(use.choose ?? {}));
    for (const [k, v] of f.fixed) if (k.startsWith(`${use.id}/`)) fixed.set(k.slice(use.id.length + 1), v);
    visit({ impl: child, prefix: `${path}/`, factor, quantities, state: childState, bindings, fixed, stack: [...f.stack, child.id], approx });
    aliases.set(path, `${path}/${child.outputs[port.port]!.from}`);
  }

  /** The parent's demand in the child's param units; only output measures convert, through the child's output facts, then the Product's. */
  function inParamUnits(demand: Quantity, paramDefault: string, use: UseNode, child: Implementation, port: string): Quantity | undefined {
    const made = child.produces.find((p) => p.port === port)!.product;
    const facts = use.measured === "after" ? [...(child.outputs[port]?.conversions ?? []), ...conversionsOf(lib, made)] : [];
    return convertQuantity(demand, parseQuantity(paramDefault), facts);
  }

  /** Why the pinned Implementation can't serve this use. Fatal problems leave the use unexpanded (bought). */
  function check(impl: Implementation, use: UseNode, demand: Quantity, state: Record<string, string>, f: Frame): { text: string; fatal: boolean }[] {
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
    return [
      bounds?.min && compareQuantities(measure, parseQuantity(bounds.min))! < 0 ? `${formatQuantity(demand)} is below its min ${bounds.min}` : "",
      bounds?.max && compareQuantities(measure, parseQuantity(bounds.max))! > 0 ? `${formatQuantity(demand)} is above its max ${bounds.max}` : "",
    ].filter(Boolean).map((text) => ({ text, fatal: false }));
  }

  function edge(item: InItem, f: Frame): XEdge {
    if (typeof item === "string") return { from: f.prefix + item };
    return {
      from: f.prefix + item.from,
      ...(item.qty ? { qty: item.qty === "remainder" ? "remainder" : scaled(parseQuantity(item.qty), f.factor, f.approx) } : {}),
      ...(item.as_needed ? { asNeeded: true } : {}),
    };
  }

  function qty(q: string, f: Frame, fixed: boolean): Quantity {
    if (q.startsWith("$")) {
      const v = f.quantities.get(q.slice(1));
      if (!v) throw new Error(`${f.impl.id}: unknown param ${q}`);
      return v;
    }
    const parsed = parseQuantity(q);
    return fixed ? parsed : scaled(parsed, f.factor, f.approx);
  }
}

function scaled(q: Quantity, factor: Rational, approx: boolean): Quantity {
  const s = scaleQuantity(q, factor);
  return approx ? { terms: s.terms.map((t) => ({ ...t, approx: true })) } : s;
}

function stateKey(name: string, of: string | undefined): string {
  return of ? of.slice(of.lastIndexOf(".") + 1) : name;
}

function demandParam(impl: Implementation, measured: "before" | "after") {
  const want = measured === "before" ? "input" : "output";
  return Object.entries(impl.params).find(([, p]) => p.kind !== "state" && (p.measures ?? (p.kind === "scale" ? "output" : "input")) === want);
}

function initParams(impl: Implementation, overrides: Readonly<Record<string, string>>, issues: string[]) {
  let factor: Rational = ONE;
  const quantities = new Map<string, Quantity>();
  const state: Record<string, string> = {};
  for (const [k, p] of Object.entries(impl.params)) {
    const value = overrides[k] ?? p.default;
    if (p.kind === "state") {
      state[k] = value;
      continue;
    }
    const q = parseQuantity(value);
    quantities.set(k, q);
    if (overrides[k] !== undefined) {
      const r = quantityRatio(q, parseQuantity(p.default));
      if (r) factor = r;
      else issues.push(`param ${k}=${value} not comparable with default ${p.default}`);
    }
  }
  return { factor, quantities, state };
}

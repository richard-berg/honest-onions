import {
  type Implementation,
  type InItem,
  type Node,
  type Quantity,
  type Rational,
  type UseNode,
  ONE,
  compareQuantities,
  formatQuantity,
  parseQuantity,
  quantityRatio,
  scaleQuantity,
} from "@honestonions/recipe-schema";
import type { Library } from "./library.ts";
import { refOf, topoOrder } from "./graph.ts";

export interface ExpandOptions {
  /** Root param overrides: a state value or a canonical quantity. */
  readonly params?: Readonly<Record<string, string>>;
  /** Product id -> Implementation id, overriding selection everywhere. */
  readonly select?: Readonly<Record<string, string>>;
  /** Choice node path -> option key. */
  readonly choose?: Readonly<Record<string, string>>;
  readonly includeOptional?: boolean;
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
  /** A `use` with no applicable Implementation; treated as a purchase. */
  unresolved?: boolean;
  inputs: XEdge[];
  after: string[];
}

export interface Candidate {
  readonly impl: string;
  readonly ok: boolean;
  readonly reason?: string;
}

export interface Selection {
  readonly at: string;
  readonly product: string;
  readonly state: Readonly<Record<string, string>>;
  readonly demand: Quantity;
  readonly measured: "before" | "after";
  readonly chosen?: string;
  readonly candidates: readonly Candidate[];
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
  readonly stack: readonly string[];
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
  const aliases = new Map<string, string>();

  const rootParams = initParams(root, opts.params ?? {}, issues);
  visit({ impl: root, prefix: "", factor: rootParams.factor, quantities: rootParams.quantities, state: rootParams.state, bindings: {}, stack: [root.id] });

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
  return { root: rootId, factor: rootParams.factor, nodes: ordered, selections, dropped, issues };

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
          if (node.optional && !opts.includeOptional) {
            dropped.push({ path, impl: impl.id, node, reason: "optional" });
            continue;
          }
          const key = opts.choose?.[path] ?? node.default;
          const option = node.options[key];
          if (!option) {
            issues.push(`${path}: unknown option ${key}`);
            continue;
          }
          const xn: XNode = { ...base, option: key, ...(option.product ? { product: option.product } : {}) };
          if (option.qty) xn.qty = scaleQuantity(parseQuantity(option.qty), f.factor);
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
          if (node.optional && !opts.includeOptional && !(node.in?.length)) {
            dropped.push({ path, impl: impl.id, node, reason: "optional" });
            continue;
          }
          nodes.push(base);
          continue;
        }
        case "discard":
          nodes.push(base);
          continue;
        case "use":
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
    const forced = opts.select?.[use.product] ?? (use.select.implementation !== "any" ? use.select.implementation : undefined);
    const pool = forced ? [lib.implementations.get(forced)].filter((x) => x !== undefined) : (lib.byProduct.get(use.product) ?? []);
    if (forced && pool.length === 0) issues.push(`${path}: selected implementation ${forced} not found`);
    const candidates = pool.map((impl) => check(impl, use, demand, state, f.stack, forced !== undefined));
    const chosenId = candidates.find((c) => c.ok)?.impl;
    selections.push({ at: path, product: use.product, state, demand, measured: use.measured, ...(chosenId ? { chosen: chosenId } : {}), candidates });
    if (!chosenId) {
      nodes.push({ ...base, product: use.product, qty: demand, unresolved: true });
      return;
    }
    const child = lib.implementations.get(chosenId)!;
    const [pname, param] = demandParam(child, use.measured)!;
    const factor = quantityRatio(demand, parseQuantity(param.default))!;
    const quantities = new Map<string, Quantity>([[pname, demand]]);
    const childState: Record<string, string> = {};
    for (const [k, p] of Object.entries(child.params)) {
      if (p.kind === "state") childState[k] = state[stateKey(k, p.of)] ?? p.default;
      else if (k !== pname) quantities.set(k, scaleQuantity(parseQuantity(p.default), factor));
    }
    const bindings: Record<string, Binding> = {};
    for (const [k, b] of Object.entries(use.bind ?? {})) {
      bindings[k] = {
        ...(b.from ? { from: f.prefix + b.from } : {}),
        ...(b.product ? { product: b.product } : {}),
        ...(b.qty ? { qty: b.qty === "remainder" ? "remainder" : scaleQuantity(parseQuantity(b.qty), f.factor) } : {}),
      };
    }
    visit({ impl: child, prefix: `${path}/`, factor, quantities, state: childState, bindings, stack: [...f.stack, child.id] });
    const port = child.produces.find((p) => p.product === use.product)?.port ?? child.produces[0]!.port;
    aliases.set(path, `${path}/${child.outputs[port]!.from}`);
  }

  function check(impl: Implementation, use: UseNode, demand: Quantity, state: Record<string, string>, stack: readonly string[], forced: boolean): Candidate {
    const no = (reason: string): Candidate => ({ impl: impl.id, ok: false, reason });
    if (stack.includes(impl.id)) return no("cycle");
    if (stack.length >= MAX_DEPTH) return no("too deep");
    const dp = demandParam(impl, use.measured);
    if (!dp) return no(`no param measuring the ${use.measured === "before" ? "input" : "output"}`);
    const [pname, param] = dp;
    if (compareQuantities(demand, parseQuantity(param.default)) === undefined) {
      return no(`demand ${formatQuantity(demand)} not comparable with ${pname} ${param.default}`);
    }
    for (const [k, v] of Object.entries(state)) {
      const sp = Object.entries(impl.params).find(([name, p]) => p.kind === "state" && stateKey(name, p.of) === k);
      if (!sp) return no(`cannot make state ${k}=${v}`);
      const values = lib.products.get(use.product)?.state?.[k]?.values;
      if (values && !values.includes(v)) return no(`unknown state ${k}=${v}`);
    }
    const bounds = impl.applies?.[pname];
    const outside =
      bounds?.min && compareQuantities(demand, parseQuantity(bounds.min))! < 0 ? `below min ${bounds.min}`
      : bounds?.max && compareQuantities(demand, parseQuantity(bounds.max))! > 0 ? `above max ${bounds.max}`
      : undefined;
    if (outside && !forced) return no(outside);
    return { impl: impl.id, ok: true, ...(outside ? { reason: `forced, although ${outside}` } : {}) };
  }

  function edge(item: InItem, f: Frame): XEdge {
    if (typeof item === "string") return { from: f.prefix + item };
    return {
      from: f.prefix + item.from,
      ...(item.qty ? { qty: item.qty === "remainder" ? "remainder" : scaleQuantity(parseQuantity(item.qty), f.factor) } : {}),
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
    return fixed ? parsed : scaleQuantity(parsed, f.factor);
  }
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

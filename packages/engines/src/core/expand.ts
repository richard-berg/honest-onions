import {
  type Conversion,
  type Implementation,
  type InItem,
  type Node,
  type OpNode,
  type Pin,
  type Quantity,
  type Rational,
  type UseNode,
  ONE,
  ZERO,
  add,
  canonicalJson,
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
import { countRounding, isPointQuantity } from "./amounts.ts";
import { branchOwners } from "./choice-branches.ts";
import { type Library, conversionsOf, isA, pinLabel, portFor } from "./library.ts";
import { nodeOfRef, rateTerm, refOf, topoOrder } from "./graph.ts";
import { compareCodeUnits } from "./order.ts";
import { type VesselRounds, declaredRounds } from "./rounds.ts";
import { type Scaling, convertBatchQuantity, scaled } from "./scaling.ts";

/**
 * A user's saved preferences. They only pick among options a recipe offers.
 * @experimental
 */
export interface Preferences {
  /** "<implementation>/<node>" -> option key. */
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
  /** The cook's picks: node path -> option key. */
  readonly choose?: Readonly<Record<string, string>>;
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
  /** Inside a shared batch, the original decisions at the paths the cook can choose, including nested uses. */
  readonly members?: readonly Decision[];
}

/**
 * One prompt per original use path.
 * @experimental
 */
export function choicePrompts(decisions: readonly Decision[]): Decision[] {
  return decisions.flatMap((d) => d.members ?? [d]);
}

/** @experimental */
export interface XEdge {
  readonly from: string;
  readonly qty?: Quantity | "remainder";
  /** The draw depends on a scale or rate that cannot establish a single amount. */
  readonly uncertainQty?: true;
  readonly asNeeded?: boolean;
  readonly timing?: true;
  /** A progressive continuation times only the fraction of the marked draw still in the bowl. */
  readonly timingBasis?: { draw: XEdge; fraction: Rational };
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

/** What an op draws through a made use, before rounding or sharing the child's batch. */
interface Portion {
  readonly demand: Quantity;
  readonly product: string;
  readonly measured: "before" | "after";
  readonly state?: Readonly<Record<string, string>>;
  readonly outputConversions?: readonly Conversion[];
}

/** Several consumers may reach the same allocation through a shared use. */
type InputDraw = { readonly at: string; readonly amount: Quantity | Portion } | "unknown" | "byproduct";

/** @experimental */
export interface XNode {
  readonly path: string;
  readonly impl: string;
  readonly node: Node;
  /** An output whose selected inline alternative resolves to this producer. */
  choiceOutputPort?: string;
  /** Output step whose equipment this finishing step continues using. */
  equipmentFrom?: string;
  /** The author allows two rounds on this slot. The Cook's equipment determines whether it needs them. */
  readonly rounds?: VesselRounds;
  readonly product?: string;
  readonly factor: Rational;
  /** The enclosing recipe's state params. */
  readonly state: Readonly<Record<string, string>>;
  /** State of the ingredient as measured, absent for the Product's bought form. */
  readonly measuredState?: Readonly<Record<string, string>>;
  /** On a split batch's continuing step: the lower state the food has already reached. */
  reached?: Readonly<Record<string, string>>;
  qty?: Quantity;
  /** The amount or declared operation yield depends on an uncertain scale, rate or rounding increment. */
  readonly uncertainQty?: true;
  /** An operation's declared yields inherit an approximate scale even when the factor is a single ratio. */
  readonly approxScale?: true;
  /** A fixed requirement per equipment batch, kept separate from the unknown total. */
  perBatch?: { slot: string; qty: Quantity; exact?: Quantity; uncertainQty?: true };
  /** The source's second measure at this recipe's scale, independent of purchase rounding. */
  equivalent?: Quantity;
  /** Multiple resolved draws share this input's equivalent. */
  sharedPool?: true;
  /** The exact scaled amount, where `qty` was rounded to a whole count (the Product's `round_to`). */
  exact?: Quantity;
  option?: string;
  /** Scaled pantry ingredients of a selected blend, with the same count rounding as individual inputs. */
  readonly blend?: readonly {
    product: string;
    qty: Quantity;
    exact?: Quantity;
    measuredState?: Readonly<Record<string, string>>;
  }[];
  /** Open input fed by an edge from the parent, so it is not bought separately. */
  boundFrom?: string;
  /** A purchase bound as a remainder has no source from which to determine its amount. */
  boundRemainder?: true;
  /** A `use` pinned to a purchase: a shopping-list leaf. */
  bought?: boolean;
  /** A `use` whose pinned Implementation can't serve it; bought instead, with an issue. */
  unresolved?: boolean;
  /** A `use` served from a shared batch: this node is its portion. */
  batch?: string;
  /** For plating ops, authored input ref → surviving local ref after resolving aliases. */
  placementSources?: ReadonlyMap<string, string>;
  /** Resolved input index → the amounts supplied from source to consumer through uses. */
  inputDraws?: ReadonlyMap<number, readonly InputDraw[]>;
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
  /** Portion that stays in the original vessel after the others are removed. */
  readonly continuing?: string;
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
  readonly reason: "unbound-open-input";
}

/** @experimental */
export interface Expansion {
  readonly root: string;
  readonly factor: Rational;
  readonly nodes: readonly XNode[];
  readonly selections: readonly Selection[];
  /** Every choice, with how it was resolved: the up-front prompts for a Cook. */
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
  readonly uncertainScale: boolean;
  /** The use's `step` in the child's param units. */
  readonly step?: Quantity;
  readonly state: Readonly<Record<string, string>>;
  key?: string | null;
  batch?: string;
  /** The decisions inside this use's own expansion, kept when it joins a batch. */
  inner?: Decision[];
}

type Amount = { qty: Quantity; uncertainQty?: true };
type Binding = { product?: string; feed?: XEdge; purchase?: Amount | "remainder" };

interface Frame {
  readonly impl: Implementation;
  readonly prefix: string;
  readonly factor: Rational;
  /** Ordinary expansion can use a lower endpoint. It cannot prove a batch count. */
  readonly uncertainScale: boolean;
  readonly quantities: ReadonlyMap<string, Quantity>;
  /** Direct $param references keep the use's units until the child rounds up. Rates use the param's own unit. */
  readonly shownDemand?: { readonly name: string; readonly qty: Quantity };
  readonly state: Readonly<Record<string, string>>;
  readonly bindings: Readonly<Record<string, Binding>>;
  /** A parent fixes one pick per relative path. */
  readonly fixed: ReadonlyMap<string, string>;
  readonly stack: readonly string[];
  /** The scale factor came through a Product conversion fact. */
  readonly approx: boolean;
}

/** Keep a state label inside one path segment, separate from ports and other generated suffixes. */
function splitLabel(value: string): string {
  return value.replace(/[./%@#:|]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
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
  return new ExpansionBuilder(lib, rootId, opts).build(root);
}

/** All mutable state belongs to one expansion, including its nested batches. */
class ExpansionBuilder {
  private readonly lib: Library;
  private readonly rootId: string;
  private readonly opts: ExpandOptions;
  private issues: string[] = [];
  private readonly choiceConflicts = new Set<string>();
  private readonly nodes: XNode[] = [];
  private readonly dropped: Dropped[] = [];
  private readonly selections: Selection[] = [];
  private readonly decisions: Decision[] = [];
  private readonly aliases = new Map<string, XEdge>();
  private subs: Sub[] = [];
  private readonly batches = new Map<string, Batch>();

  constructor(lib: Library, rootId: string, opts: ExpandOptions) {
    this.lib = lib;
    this.rootId = rootId;
    this.opts = opts;
  }

  build(root: Implementation): Expansion {
    const rootParams = initParams(this.lib, root, this.opts.params ?? {}, this.issues);
    this.visit({
      impl: root,
      prefix: "",
      factor: rootParams.factor,
      uncertainScale: rootParams.uncertainScale,
      quantities: rootParams.quantities,
      state: rootParams.state,
      bindings: {},
      fixed: new Map(),
      stack: [root.id],
      approx: false,
    });
    this.batchShared();
    return this.finish(root, rootParams);
  }

  /** Resolve references after batching, then order each output's dependencies. */
  private finish(root: Implementation, rootParams: ReturnType<typeof initParams>): Expansion {
    const { rootId, nodes, issues, selections, decisions, dropped, batches, aliases } = this;
    const uses = new Map(this.subs.map((sub) => [sub.path, sub]));
    const portion = (s: Sub): InputDraw =>
      s.base.uncertainQty
        ? "unknown"
        : {
            at: s.path,
            amount: { demand: s.demand, ...this.outputMeasure(s.use, s.child, s.port, s.state) },
          };
    const byPath = new Map(nodes.map((n) => [n.path, n]));

    const nodeOf = (ref: string) => (byPath.has(ref) ? ref : ref.slice(0, ref.lastIndexOf(".")));
    const resolveDraw = (ref: string, passed?: InputDraw[]) => {
      let cur = ref;
      let subject: string | undefined;
      for (let hops = 0; hops < 64; hops++) {
        const node = cur.includes(".") ? cur.slice(0, cur.lastIndexOf(".")) : cur;
        // Keep the parent's component name, even when the draw resolves inside a sub-recipe.
        const use = uses.get(node);
        if (use) {
          subject ??= cur;
          // An unqualified shared use already has its own portion node.
          const primary = cur === node || cur === `${node}.${use.port}`;
          if (!use.batch || cur !== node) passed?.push(primary ? portion(use) : "byproduct");
        }
        if (node !== cur) {
          const port = cur.slice(node.length + 1);
          if (use) {
            const out = use.child.outputs[port];
            if (!out || !Object.hasOwn(use.child.outputs, port)) {
              issues.push(`${ref}: the sub-recipe has no output ${port}`);
              return undefined;
            }
            cur = `${use.batch ?? use.path}/${out.from}`;
            continue;
          }
          // Keep the graph edge, but don't let a purchase supply a made byproduct or an undeclared port.
          const step = byPath.get(node)?.node;
          if (step?.kind !== "op" || !step.out || !Object.hasOwn(step.out, port)) passed?.push("unknown");
        }
        const next = aliases.get(node);
        if (!next) return byPath.has(node) ? { from: cur, subject: subject ?? cur } : undefined;
        if (next.uncertainQty || next.asNeeded || next.qty === "remainder") passed?.push("unknown");
        else if (next.qty) passed?.push({ at: node, amount: next.qty });
        cur = next.from;
      }
      issues.push(`alias loop at ${ref}`);
      return undefined;
    };
    const resolve = (ref: string) => resolveDraw(ref)?.from;
    const local = (ref: string) => ref.slice(ref.lastIndexOf("/") + 1);
    // Resolve output choices in the same frame as their consumers, after shared
    // batches have replaced individual uses. A pinned child keeps its own output limits.
    for (const decision of decisions) {
      if (!aliases.has(decision.path)) continue;
      const impl = this.lib.implementations.get(decision.impl);
      if (!impl) continue;
      const id = local(decision.path);
      const output = Object.entries(impl.outputs).find(([, o]) => o.from === id);
      if (!output) continue;
      const ref = resolve(decision.path);
      const producer = ref && byPath.get(nodeOf(ref));
      if (producer && producer.impl === impl.id) producer.choiceOutputPort = output[0];
    }
    const drawnPools = new Set<string>();

    for (const n of nodes) {
      const sources = n.node.kind === "op" && n.node.placements ? new Map<string, string>() : undefined;
      if (sources) n.placementSources = sources;
      const inputs: XEdge[] = [];
      const draws = new Map<number, InputDraw[]>();
      for (const e of n.inputs) {
        const passed: InputDraw[] = [];
        const member = n.batch && uses.get(n.path);
        if (member) passed.push(portion(member));
        const draw = resolveDraw(e.from, passed);
        if (!draw) continue;
        const { from, subject } = draw;
        sources?.set(local(e.from), local(subject));
        // Count resolved draws, so inactive alternatives do not share a pool.
        const src = byPath.get(nodeOf(from));
        if (!src?.perBatch && (src?.equivalent || src?.boundFrom !== undefined)) {
          if (drawnPools.has(src.path)) src.sharedPool = true;
          drawnPools.add(src.path);
        }
        if (passed.length) draws.set(inputs.length, passed.reverse());
        inputs.push({ ...e, from });
      }
      n.inputs = inputs;
      if (draws.size) n.inputDraws = draws;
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
    this.continuePreparations(byPath);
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
  }

  /** A finishing operation can keep the preparation's equipment across a pin.
   * Resolve this only after batching and choice selection establish the actual draw.
   */
  private continuePreparations(byPath: ReadonlyMap<string, XNode>): void {
    const candidates = new Map<string, Sub[]>();
    for (const sub of this.subs) {
      const slots = Object.entries(sub.parent.impl.equipment ?? {});
      if (!slots.length || !slots.every(([, spec]) => spec["continue_from"] === sub.use.id)) continue;
      const source = sub.batch ?? sub.path;
      candidates.set(source, [...(candidates.get(source) ?? []), sub]);
    }
    for (const [source, [sub, other]] of candidates) {
      // Independent finishes cannot both keep one vessel.
      if (!sub || other) continue;
      const { child, parent, path, port } = sub;
      const output = child.outputs[port];
      if (!output?.vessel) continue;
      const producer = byPath.get(source + "/" + output.from);
      if (producer?.node.kind !== "op" || !producer.node.uses?.includes(output.vessel)) continue;
      // Only the final progressive portion can keep the vessel, with nothing left over.
      const portion = byPath.get(path);
      if (sub.batch && portion?.inputs[0]?.from !== producer.path) continue;
      if (this.selections.find((s) => s.at === source)?.surplus) continue;
      const producerSlots = producer.node.uses;
      const slots = Object.entries(parent.impl.equipment ?? {});
      const matches = slots.every(([slot, { continue_from: _source, ...spec }]) => {
        const original = child.equipment?.[slot];
        return (
          original &&
          spec.count === undefined &&
          producerSlots.includes(slot) &&
          canonicalJson(spec) === canonicalJson(original)
        );
      });
      if (!matches || !slots.some(([slot]) => slot === output.vessel)) continue;
      const finishes = this.nodes.filter(
        (n) =>
          n.impl === parent.impl.id &&
          n.path.slice(0, n.path.lastIndexOf("/") + 1) === parent.prefix &&
          n.node.kind === "op" &&
          n.node.uses?.length,
      );
      const [step, otherDraw] = this.nodes.filter((n) =>
        n.inputs.some((e) => e.from === (sub.batch ? path : producer.path)),
      );
      if (
        !step ||
        otherDraw ||
        step.node.kind !== "op" ||
        !finishes.includes(step) ||
        !finishes.every((n) => n.node === step.node)
      )
        continue;
      // A partial, indirect or repeated draw does not take over the whole vessel.
      const [draw, repeated] = step.node.in?.filter((item) => nodeOfRef(refOf(item)) === sub.use.id) ?? [];
      if (draw !== sub.use.id || repeated) continue;
      const { uses } = step.node;
      if (!slots.every(([slot]) => uses?.includes(slot))) continue;
      for (const n of finishes) n.equipmentFrom = producer.path;
      const batch = this.batches.get(source);
      if (batch && portion) {
        this.batches.set(source, { ...batch, continuing: path });
        portion.after.push(...batch.members.filter((m) => m.path !== path).map((m) => m.path));
      }
    }
  }

  private batchInputPaths(): Set<string> {
    return new Set(this.nodes.filter((n) => n.perBatch).map((n) => n.path));
  }

  /** The batch key of a use: same recipe, version, port, measure, state (but for one progressive state it can be split along), and resolved choices; null if it binds parent inputs. */
  private keyOf(s: Sub): string | null {
    if (Object.keys(s.use.bind ?? {}).length) return null;
    const inner = this.decisions
      .filter((d) => d.path.startsWith(`${s.path}/`))
      .map((d) => `${d.path.slice(s.path.length + 1)}=${d.option}`)
      .sort();
    const version = "implementation" in s.use.select ? (s.use.select.version ?? "") : "";
    const loose = this.splitKey(s);
    const state = Object.entries(s.state)
      .filter(([k]) => k !== loose)
      .sort();
    return JSON.stringify([s.child.id, version, s.port, s.use.measured, state, loose ?? "", inner]);
  }

  /** The one progressive state a batch may be split along: exactly one op of the child depends on it. */
  private splitKey(s: Sub): string | undefined {
    const states = this.lib.products.get(s.use.product)?.state;
    const [progressive, other] = Object.entries(s.state).filter(([key]) => states?.[key]?.progressive);
    if (!progressive || other) return undefined;
    const [key] = progressive;
    return this.splitStep(s, key) ? key : undefined;
  }

  private splitStep({ child, port }: Sub, key: string) {
    const { product } = producedAt(child, port);
    // Count all ops referring to this dimension before choosing the output Product's parameters.
    // A second op using another Product's parameter still needs a separate preparation.
    const candidates = Object.entries(child.params).filter(
      ([name, param]) => param.kind === "state" && stateKey(name, param.of) === key,
    );
    const refersTo = (op: OpNode, name: string) =>
      (typeof op.time?.duration === "object" && op.time.duration["by"] === name) ||
      op.text.includes(`{${name}}`) ||
      JSON.stringify(op.time?.endpoint ?? {}).includes(`{${name}}`);
    const [op, other] = child.nodes.filter(
      (node): node is OpNode => node.kind === "op" && candidates.some(([name]) => refersTo(node, name)),
    );
    if (!op?.in?.length || other) return undefined;
    // The earlier share must come from food, never an equipment setup or its supplies.
    const sources = new Set(op.in.map((item) => nodeOfRef(refOf(item))));
    const hasFood = child.nodes.some(
      (n) => sources.has(n.id) && n.kind !== "discard" && (n.kind !== "input" || (!n.utility && !n.per_batch)),
    );
    if (!hasFood) return undefined;
    const params = candidates
      .filter(([name, param]) => this.servesProduct(param, product) && refersTo(op, name))
      .map(([name]) => name)
      .sort(compareCodeUnits);
    return params.length ? { op, params } : undefined;
  }

  /**
   * Splits a batch made to its highest state: each lower state's share comes out where the one
   * state-dependent op reaches it (a copy of that op at the lower state), and the rest carries on.
   */
  private split(name: string, group: Sub[], key: string, top: string, made: Quantity): void {
    const first = group[0]!;
    const { child, use } = first;
    const values = this.lib.products.get(use.product)!.state![key]!.values;
    const out = `${name}/${child.outputs[first.port]!.from}`;
    const portion = (s: Sub, from: string) =>
      (this.nodes.find((n) => n.path === s.path)!.inputs = [{ from, qty: s.demand }]);
    for (const s of group) if (s.state[key] === top) portion(s, out);
    const levels = [...new Set(group.map((s) => s.state[key]!))]
      .filter((v) => v !== top)
      .sort((a, b) => values.indexOf(a) - values.indexOf(b));
    const step = this.splitStep(first, key);
    if (!step) return;
    const { op, params } = step;
    const path = `${name}/${op.id}`;
    const d = this.nodes.find((n) => n.path === path);
    if (!d) return;
    const batchInputs = this.batchInputPaths();
    const consumables = d.inputs.filter((e) => batchInputs.has(e.from));
    let cur = d.inputs;
    const draw = d.inputs.find((e) => e.timing);
    let fraction = ONE;
    // The batch goes on only once the earlier shares are out.
    const taken: string[] = [];
    let reached: Record<string, string> | undefined;
    for (const v of levels) {
      const level = Object.fromEntries(params.map((param) => [param, v]));
      const state = { ...d.state, ...level };

      const at: XNode = {
        ...d,
        path: `${d.path}@${splitLabel(v)}`,
        state,
        inputs: cur,
        after: [...d.after, ...taken],
        ...(reached ? { reached } : {}),
      };
      this.nodes.push(at);
      reached = level;

      // Each active step consumes a fresh amount for its own batches.

      for (const s of group) {
        if (s.state[key] !== v) continue;
        portion(s, at.path);
        taken.push(s.path);
        if (draw) fraction = sub(fraction, quantityRatio(s.measure, made)!);
      }
      cur = [
        { from: at.path, qty: "remainder", ...(draw ? { timing: true, timingBasis: { draw, fraction } } : {}) },
        ...consumables,
      ];
    }
    d.inputs = cur;
    d.after = [...d.after, ...taken];
    if (reached) d.reached = reached;
  }

  /** Removes everything expanded under `prefix` (a use's or a batch's path). */
  private prune(prefix: string): void {
    const under = (p: string) => p.startsWith(`${prefix}/`);
    const keep = <T>(list: T[], at: (x: T) => string) =>
      list.splice(0, list.length, ...list.filter((x) => !under(at(x))));
    keep(this.nodes, (n) => n.path);
    keep(this.selections, (s) => s.at);
    keep(this.decisions, (d) => d.path);
    keep(this.dropped, (d) => d.path);
    // A batch replaces the use's expansion, but the cook's ignored picks still belong to their original paths.
    this.issues = this.issues.filter((i) => this.choiceConflicts.has(i) || (!under(i) && !i.startsWith(`${prefix}: `)));
    this.subs = this.subs.filter((s) => !under(s.path));
    for (const k of [...this.aliases.keys()]) if (under(k)) this.aliases.delete(k);
  }

  /**
   * Makes a sub-recipe once for every use with the same batch key: one expansion at the summed
   * demand, and a portion node per use. The cook can keep them separate (`batch:<impl>=separate`).
   */
  private batchShared(): void {
    const names = new Map<string, string>();
    const separate = new Set<string>();
    const depth = (p: string) => p.split("/").length;
    for (let round = 0; round < 100; round++) {
      for (const s of this.subs) if (s.key === undefined) s.key = this.keyOf(s);
      const groups = new Map<string, Sub[]>();
      for (const s of this.subs)
        if (s.key && !separate.has(s.key)) groups.set(s.key, [...(groups.get(s.key) ?? []), s]);
      for (const key of names.keys()) if (!groups.has(key) && !separate.has(key)) groups.set(key, []);
      const changed = [...groups.entries()]
        .filter(([key, g]) => {
          const name = names.get(key);
          const current = name ? (this.batches.get(name)?.members.map((m) => m.path) ?? []) : [];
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
        this.decisions.splice(
          this.decisions.findIndex((d) => d.path === name),
          1,
        );
        this.dissolve(name, group[0]);
        continue;
      }
      if (name === undefined) {
        const stem = `batch:${group[0]!.child.id}`;
        const taken = new Set(names.values());
        name = stem;
        for (let i = 2; taken.has(name); i++) name = `${stem}-${i}`;
        names.set(key, name);
        const pick = this.opts.choose?.[name];
        if (pick !== undefined && pick !== "together" && pick !== "separate")
          this.issues.push(`${name}: unknown option ${pick}`);
        const option = pick === "separate" ? "separate" : "together";
        this.decisions.push({
          path: name,
          impl: this.rootId,
          options: ["together", "separate"],
          option,
          by: pick === option ? "cook" : "default",
        });
        if (option === "separate") {
          separate.add(key);
          continue;
        }
      }
      this.rebuild(name, group);
    }
    this.issues.push("batching did not settle");
  }

  /** Removes a batch's own expansion and selection. */
  private unbatch(name: string): void {
    this.prune(name);
    this.selections.splice(0, this.selections.length, ...this.selections.filter((s) => s.at !== name));
    this.batches.delete(name);
  }

  /** A batch left with one use (or none) dissolves: that use expands on its own again. */
  private dissolve(name: string, s: Sub | undefined): void {
    this.unbatch(name);
    if (s?.batch !== name) return;
    this.nodes.splice(
      this.nodes.findIndex((n) => n.path === s.path),
      1,
    );
    this.selections.splice(
      this.selections.findIndex((x) => x.at === s.path),
      1,
    );
    this.subs = this.subs.filter((x) => x !== s);
    this.expandUse(s.use, s.path, s.parent, s.base);
  }

  private rebuild(name: string, group: Sub[]): void {
    this.unbatch(name);
    const [first] = group as [Sub, ...Sub[]];
    for (const s of group) {
      if (s.batch === name) continue;
      s.inner = this.decisions.filter((d) => d.path.startsWith(`${s.path}/`));
      this.prune(s.path);
      const at = this.selections.findIndex((x) => x.at === s.path);
      // The batch reports what is made and left over; a member keeps only its own demand.
      const { made: _made, surplus: _surplus, ...own } = this.selections[at]!;
      this.selections[at] = { ...own, problems: [], batch: name };
      this.aliases.delete(s.path);
      this.nodes.push({
        ...s.base,
        product: s.use.product,
        qty: s.demand,
        batch: name,
        inputs: [{ from: `${name}/${s.child.outputs[s.port]!.from}`, qty: s.demand }],
      });
      s.batch = name;
    }
    const { child, use } = first;
    const loose = this.splitKey(first);
    const values = loose ? this.lib.products.get(use.product)!.state![loose]!.values : [];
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
    const problems = this.check(child, use, make, { ...state }, first.parent);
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
    const at = this.selections.push(sel) - 1;
    for (const p of problems) this.issues.push(`${name}: ${child.id}: ${p.text}`);
    const fixed = new Map((first.inner ?? []).map((d) => [d.path.slice(first.path.length + 1), d.option]));
    const made =
      this.expandChild(
        child,
        use.measured,
        first.port,
        make,
        make,
        { ...state },
        name,
        {},
        fixed,
        [...first.parent.stack, child.id],
        first.parent.approx,
        group.some((s) => s.uncertainScale),
      ) ?? (make !== measure ? make : undefined);
    if (made) {
      const surplus = minus(made, measure);
      this.selections[at] = { ...sel, made, ...(surplus ? { surplus } : {}) };
    }
    // Members agree on each option, but a parent may have fixed it for only one use.
    // Keep the original paths for prompts, even when a member is itself inside another batch.
    const byPath = new Map<string, Decision[]>();
    for (const s of group)
      for (const original of s.inner ?? []) {
        const path = name + original.path.slice(s.path.length);
        const members = byPath.get(path) ?? [];
        members.push(...(original.members ?? [original]));
        byPath.set(path, members);
      }
    for (const [i, d] of this.decisions.entries()) {
      const members = byPath.get(d.path);
      const orig = members?.[0];
      if (orig) this.decisions[i] = { ...d, by: orig.by, ...(orig.ambiguous ? { ambiguous: true } : {}), members };
    }
    if (loose) this.split(name, group, loose, top!, made ?? measure);
    this.batches.set(name, {
      path: name,
      impl: child.id,
      product: use.product,
      made: made ?? measure,
      members: group.map((s) => ({ path: s.path, demand: s.demand, state: s.state })),
    });
  }

  /** Parent's fix, then the cook's pick, then a saved preference, then the author's default. */
  private decide(f: Frame, node: Extract<Node, { kind: "choice" }>, path: string): string | undefined {
    const options = Object.keys(node.options);
    const fallback = node.default;
    const record = (option: string, by: DecidedBy, ambiguous = false) => {
      this.decisions.push({ path, impl: f.impl.id, options, option, by, ...(ambiguous ? { ambiguous } : {}) });
      return option;
    };
    const fixed = f.fixed.get(node.id);
    const cook = this.opts.choose?.[path];
    const option = fixed ?? cook;
    if (option !== undefined) {
      if (!options.includes(option)) {
        this.issues.push(`${path}: unknown option ${option}`);
        return undefined;
      }
      if (fixed !== undefined && cook !== undefined && cook !== fixed) {
        const conflict = `${path}: the parent recipe fixed ${fixed}; the cook's ${cook} is ignored`;
        if (!this.choiceConflicts.has(conflict)) this.issues.push(conflict);
        this.choiceConflicts.add(conflict);
      }
      return record(option, fixed !== undefined ? "parent" : "cook");
    }
    const pref = this.opts.prefs?.choices?.[`${f.impl.id}/${node.id}`];
    if (pref !== undefined && options.includes(pref)) return record(pref, "preference");
    if (this.opts.prefs?.pins) {
      const pins = this.opts.prefs.pins;
      const matches = options.filter((k) => {
        const o = node.options[k]!;
        return "select" in o && pins[o.product] === pinLabel(o.select);
      });
      if (matches.length === 1) return record(matches[0]!, "preference");
      if (matches.length > 1) return record(fallback, "default", true);
    }
    return record(fallback, "default");
  }

  private visit(f: Frame): void {
    const { impl, prefix } = f;
    const owners = branchOwners(impl);
    const picks = new Map<string, string | undefined>();
    const select = (choice: Extract<Node, { kind: "choice" }>) => {
      if (!picks.has(choice.id)) picks.set(choice.id, this.decide(f, choice, prefix + choice.id));
      return picks.get(choice.id);
    };
    const active = (id: string): boolean => {
      const chain = [];
      let owner = owners.get(id);
      while (owner) {
        if (chain.length >= owners.size) return false;
        chain.push(owner);
        owner = owners.get(owner.choice.id);
      }
      return chain.reverse().every(({ choice, key }) => select(choice) === key);
    };
    for (const node of impl.nodes) {
      if (!active(node.id)) continue;
      const path = prefix + node.id;
      const base = {
        path,
        impl: impl.id,
        node,
        factor: f.factor,
        state: f.state,
        inputs: "in" in node && node.in ? node.in.map((i) => this.edge(i, f)) : [],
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
          const binding = node.open ? f.bindings[node.id] : undefined;
          if (node.open && !binding) {
            this.dropped.push({ path, impl: impl.id, node, reason: "unbound-open-input" });
            continue;
          }
          const product = binding?.product ?? node.product;
          const xn: XNode = {
            ...base,
            product,
            ...(node.measured !== "before" && this.ingredientState(product, node.state)),
          };
          if (node.equivalent) xn.equivalent = this.qty(node.equivalent.qty, f, node.scaling).qty;
          if (binding?.feed) {
            xn.boundFrom = binding.feed.from;
            xn.inputs = [binding.feed];
          } else if (binding) {
            if (binding.purchase === "remainder") xn.boundRemainder = true;
            else if (binding.purchase) Object.assign(xn, this.inputAmount(product, binding.purchase));
          } else if (node.qty) {
            const amount = this.inputAmount(product, this.qty(node.qty, f, node.scaling));
            if (node.per_batch) xn.perBatch = { slot: node.per_batch, ...amount };
            else Object.assign(xn, amount);
          }
          this.nodes.push(xn);
          continue;
        }
        case "choice": {
          const key = select(node);
          if (key === undefined) continue;
          const option = node.options[key]!;
          if ("inline" in option) {
            const r = option.result;
            if (typeof r === "string") this.aliases.set(path, { from: prefix + r });
            else if ("after" in r) this.aliases.set(path, { from: prefix + r.after });
            continue;
          }
          if ("select" in option) {
            const use: UseNode = { id: node.id, kind: "use", ...option };
            this.expandUse(use, path, f, { ...base, node: use, option: key });
            continue;
          }
          // An empty set is omitted in canonical form. Check before filtering out utility components.
          const inputs = option.inputs?.length ? option.inputs : undefined;
          // Order the pantry fields by their canonical JSON before scaling.
          const blend = inputs
            ?.filter((input) => !input.utility)
            .map(({ product, qty, state }) => {
              const measured = this.ingredientState(product, state);
              return { product, qty, measured, key: canonicalJson([product, qty, measured]) };
            })
            .sort((a, b) => compareCodeUnits(a.key, b.key))
            .map(({ product, qty, measured }) => ({
              product,
              ...measured,
              ...this.inputAmount(product, this.qty(qty, f)),
            }));
          this.nodes.push({
            ...base,
            option: key,
            ...(option.product
              ? { product: option.product, ...this.ingredientState(option.product, option.state) }
              : {}),
            ...(option.qty ? this.inputAmount(option.product, this.qty(option.qty, f)) : {}),
            ...(blend ? { blend } : {}),
          });
          continue;
        }
        case "op": {
          const rounds = declaredRounds(impl, node);
          const step: XNode = {
            ...base,
            ...(rounds ? { rounds } : {}),
            ...(f.uncertainScale && node.out ? { uncertainQty: true } : {}),
            ...(f.approx && node.out ? { approxScale: true } : {}),
          };
          this.nodes.push(step);
          continue;
        }
        case "discard":
          this.nodes.push(base);
          continue;
        case "use":
          this.expandUse(node, path, f, base);
          continue;
      }
    }
  }

  /** Keep the exact scaled amount alongside the count whenever a Product requires rounding. */
  private inputAmount(product: string | undefined, amount: Amount) {
    if (product === undefined) return amount;
    const exact = amount.qty;
    const { qty, increment } = countRounding(this.lib, product, exact);
    const uncertain = increment && (!isPointQuantity(increment) || cmp(increment.terms[0].lo, ZERO) <= 0);
    return {
      ...amount,
      ...(qty === exact ? {} : { qty, exact }),
      ...(uncertain ? { uncertainQty: true as const } : {}),
    };
  }

  /** Of several accepted values, the one made: first in the Product's order (the list is a set, so its own order can't say). */
  private stateMade(product: string, key: string, accepted: string | string[]): string {
    if (!Array.isArray(accepted)) return accepted;
    const order = this.lib.products.get(product)?.state?.[key]?.values ?? [];
    const rank = (v: string) => (order.includes(v) ? order.indexOf(v) : order.length);
    return accepted.toSorted((a, b) => rank(a) - rank(b) || compareCodeUnits(a, b))[0]!;
  }

  /** Resolve ingredient alternatives by the same Product order as a sub-recipe request. */
  private ingredientState(product: string, state: UseNode["state"]): { measuredState?: Record<string, string> } {
    if (!state || !Object.keys(state).length) return {};
    return {
      measuredState: Object.fromEntries(Object.entries(state).map(([k, v]) => [k, this.stateMade(product, k, v)])),
    };
  }

  private expandUse(use: UseNode, path: string, f: Frame, base: XNode): void {
    const { qty: demand, uncertainQty } = this.qty(use.qty, f);
    if (uncertainQty) base = { ...base, uncertainQty };
    const resolved = this.ingredientState(use.product, use.state);
    const state = resolved.measuredState ?? {};
    const measured = use.measured === "after" ? resolved : {};
    const whatIf = this.opts.select?.[use.product];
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
      this.selections.push({ ...selection, problems });
      for (const p of problems) this.issues.push(`${path}: buy: ${p}`);
      this.nodes.push({ ...base, ...measured, product: use.product, qty: demand, bought: true });
      return;
    }
    const implId = pin.implementation;
    const child = this.lib.implementations.get(implId);
    // "Make at least one recipe": the minimum is in the use's own units and doesn't scale.
    const step = child && this.stepOf(use, child, demand, path, state);
    const make = step ? roundUp(demand, step) : demand;
    const problems = !child
      ? [{ text: `unknown implementation ${implId}`, fatal: true }]
      : child.maturity === "L0"
        ? [{ text: `${child.id} is L0 and cannot be used as a sub-recipe`, fatal: true }]
        : this.check(child, use, make, state, f);
    const sel: Selection = { ...selection, problems: problems.map((p) => p.text) };
    const at = this.selections.push(sel) - 1;
    for (const p of problems) this.issues.push(`${path}: ${implId}: ${p.text}`);
    if (!child || problems.some((p) => p.fatal)) {
      this.nodes.push({ ...base, ...measured, product: use.product, qty: demand, unresolved: true });
      return;
    }
    const port = portFor(this.lib, child, use.product)!.port;
    const like = parseQuantity(demandParam(child, use.measured)![1].default);
    const facts = this.outputFacts(use, child, port, state);
    const measure = convertQuantity(demand, like, facts)!;
    const stepMeasure = step && convertQuantity(step, like, facts);
    const makeMeasure = make === demand ? measure : convertQuantity(make, like, facts)!;
    // Preserve the ordinary numeric expansion, but retain the evidence before
    // rounding and shared makes can turn an uncertain amount into a point.
    const uncertainScale =
      !!uncertainQty ||
      !convertBatchQuantity(demand, like, facts) ||
      (!!use.step &&
        !this.opts.trim &&
        (!step ||
          !quantityRatio(demand, step) ||
          !convertBatchQuantity(parseQuantity(use.step), demand, facts) ||
          !convertBatchQuantity(step, like, facts)));
    const bindings: Record<string, Binding> = {};
    for (const [k, b] of Object.entries(use.bind ?? {})) {
      bindings[k] = {
        ...(b.from ? { feed: this.edge({ from: b.from, qty: b.qty }, f) } : {}),
        ...(b.product ? { product: b.product } : {}),
        ...(!b.from && b.qty ? { purchase: b.qty === "remainder" ? "remainder" : this.qty(b.qty, f) } : {}),
      };
    }
    // The outermost recipe's fix wins; keys under this use's id address the child.
    const fixed = new Map(Object.entries(use.choose ?? {}));
    for (const [k, v] of f.fixed) if (k.startsWith(`${use.id}/`)) fixed.set(k.slice(use.id.length + 1), v);
    const made = this.expandChild(
      child,
      use.measured,
      port,
      makeMeasure,
      make,
      state,
      path,
      bindings,
      fixed,
      [...f.stack, child.id],
      f.approx,
      uncertainScale,
    );
    if (made || make !== demand) {
      const back = made ? convertQuantity(made, demand, facts) : make;
      const surplus = back && minus(back, demand);
      this.selections[at] = { ...sel, made: made ?? makeMeasure, ...(surplus ? { surplus } : {}) };
    }
    this.subs.push({
      path,
      use,
      base,
      parent: f,
      child,
      port,
      demand,
      measure,
      uncertainScale,
      ...(stepMeasure ? { step: stepMeasure } : {}),
      state,
    });
    this.aliases.set(path, { from: `${path}/${child.outputs[port]!.from}` });
  }

  /** A use's `step` in its demand's units; undefined (with an issue) when the two don't compare. */
  private stepOf(
    use: UseNode,
    child: Implementation,
    demand: Quantity,
    path: string,
    state: Readonly<Record<string, string>>,
  ): Quantity | undefined {
    if (!use.step || this.opts.trim) return undefined;
    const port = portFor(this.lib, child, use.product);
    if (!port) return undefined;
    const step = convertQuantity(parseQuantity(use.step), demand, this.outputFacts(use, child, port.port, state));
    if (!step) this.issues.push(`${path}: step ${use.step} not comparable with ${formatQuantity(demand)}`);
    return step;
  }

  /** Visits a pinned child at a demand in its param units; returns what it makes when whole steps round the demand up. */
  private expandChild(
    child: Implementation,
    measured: "before" | "after",
    port: string,
    measure: Quantity,
    shown: Quantity,
    state: Readonly<Record<string, string>>,
    path: string,
    bindings: Readonly<Record<string, Binding>>,
    fixed: Frame["fixed"],
    stack: readonly string[],
    approxIn: boolean,
    uncertainIn: boolean,
  ): Quantity | undefined {
    const [pname, param] = demandParam(child, measured)!;
    const made = this.batchMade(child, pname, param, measure);
    const paramDefault = parseQuantity(param.default);
    const factor = quantityRatio(made, paramDefault)!;
    const min = this.opts.trim && child.applies?.[pname]?.min;
    const uncertainScale =
      uncertainIn || !knownScale(measure, paramDefault, param.step) || (!!min && !isPointQuantity(parseQuantity(min)));
    const approx = approxIn || made.terms[0]!.approx;
    const quantities = new Map<string, Quantity>([[pname, made]]);
    // Guards and instructions use the same output state that determined the measured amount.
    const produced = producedAt(child, port);
    const output = this.outputState(child, produced, state);
    const childState: Record<string, string> = {};
    for (const [k, p] of Object.entries(child.params)) {
      if (p.kind === "state") {
        childState[k] = this.servesProduct(p, produced.product) ? stateValue(k, p, output) : p.default;
      } else if (k !== pname) quantities.set(k, scaled(parseQuantity(p.default), factor, approx));
    }
    this.visit({
      impl: child,
      prefix: `${path}/`,
      factor,
      uncertainScale,
      quantities,
      ...(made === measure ? { shownDemand: { name: pname, qty: shown } } : {}),
      state: childState,
      bindings,
      fixed,
      stack,
      approx,
    });
    return made === measure ? undefined : made;
  }

  /** What a child makes for a demand in its param units: whole steps, and under `trim` at least its `applies.min`. */
  private batchMade(impl: Implementation, pname: string, param: { step?: string | undefined }, measure: Quantity) {
    const min = this.opts.trim ? impl.applies?.[pname]?.min : undefined;
    const floor = min === undefined ? undefined : parseQuantity(min);
    const least = floor && (compareQuantities(measure, floor) ?? 0) < 0 ? floor : measure;
    return param.step ? roundUp(least, parseQuantity(param.step)) : least;
  }

  /** The Product and conversion basis both expansion and downstream consumers use for this portion. */
  private outputMeasure(use: UseNode, child: Implementation, port: string, state: Readonly<Record<string, string>>) {
    const measured = use.measured;
    if (measured === "before") return { product: use.product, measured };
    const made = producedAt(child, port);
    const outputConversions = child.outputs[port]?.conversions;
    return {
      product: made.product,
      measured,
      state: this.outputState(child, made, state),
      ...(outputConversions ? { outputConversions } : {}),
    };
  }

  private outputFacts(use: UseNode, child: Implementation, port: string, state: Readonly<Record<string, string>>) {
    const output = this.outputMeasure(use, child, port, state);
    if (output.measured !== "after") return [];
    return conversionsOf(this.lib, output.product, output.state, output.outputConversions);
  }

  /** A declared output state takes precedence over the state params for that Product. */
  private outputState(
    child: Implementation,
    made: Implementation["produces"][number],
    state: Readonly<Record<string, string>>,
  ) {
    const measured = new Map<string, string>();
    for (const [name, param] of Object.entries(child.params)) {
      if (!this.servesProduct(param, made.product)) continue;
      const key = stateKey(name, param.of);
      measured.set(key, stateValue(name, param, state));
    }
    for (const [key, declared] of Object.entries(made.state ?? {})) {
      const allowed = [declared].flat().flatMap((value) => {
        if (!value.startsWith("$")) return [value];
        const name = value.slice(1);
        const param = child.params[name];
        return param?.kind === "state" ? [stateValue(name, param, state)] : [];
      });
      // Keep the param's value only if this output can supply it.
      const selected = measured.get(key);
      if (selected !== undefined && allowed.includes(selected)) continue;
      if (allowed.length) measured.set(key, this.stateMade(made.product, key, allowed));
      else measured.delete(key);
    }
    return Object.fromEntries(measured);
  }

  private servesProduct(param: Implementation["params"][string], product: string) {
    return param.kind === "state" && (!param.of || isA(this.lib, product, stateProduct(param.of)));
  }

  /** Why the pinned Implementation can't serve this use. Fatal problems leave the use unexpanded (bought). */
  private check(
    impl: Implementation,
    use: UseNode,
    demand: Quantity,
    state: Record<string, string>,
    f: Frame,
  ): { text: string; fatal: boolean }[] {
    const fatal = (text: string) => [{ text, fatal: true }];
    const port = portFor(this.lib, impl, use.product);
    if (!port) return fatal(`does not produce ${this.lib.products.get(use.product)?.slug ?? use.product}`);
    if (f.stack.includes(impl.id)) return fatal("cycle");
    if (f.stack.length >= MAX_DEPTH) return fatal("too deep");
    const dp = demandParam(impl, use.measured);
    if (!dp) return fatal(`no param measuring the ${use.measured === "before" ? "input" : "output"}`);
    const [pname, param] = dp;
    const base = parseQuantity(param.default);
    const measure = convertQuantity(demand, base, this.outputFacts(use, impl, port.port, state));
    if (!measure) return fatal(`demand ${formatQuantity(demand)} not comparable with ${pname} ${param.default}`);
    if (!quantityRatio(measure, base)) return fatal(`${pname} ${param.default} cannot establish a scale factor`);
    const output = this.outputState(impl, port, state);
    for (const [k, v] of Object.entries(state)) {
      const params = Object.entries(impl.params).filter(
        ([name, p]) => this.servesProduct(p, port.product) && stateKey(name, p.of) === k,
      );
      if (!params.length || output[k] !== v) return fatal(`cannot make state ${k}=${v}`);
      const products = new Set([use.product, port.product]);
      for (const [, p] of params) if (p.of) products.add(stateProduct(p.of));
      for (const product of products) {
        const problem = stateIssue(this.lib, product, k, v);
        if (problem) return fatal(problem);
      }
    }
    const made = this.batchMade(impl, pname, param, measure);
    return appliesIssues(impl, pname, measure, made, demand).map((text) => ({ text, fatal: false }));
  }

  private edge(item: InItem, f: Frame): XEdge {
    if (typeof item === "string") return { from: f.prefix + item };
    return {
      from: f.prefix + item.from,
      ...(item.qty ? (item.qty === "remainder" ? { qty: "remainder" } : this.qty(item.qty, f, "edge")) : {}),
      ...(item.timing ? { timing: true as const } : {}),
      ...(item.as_needed ? { asNeeded: true } : {}),
      ...(item.requires ? { requires: item.requires } : {}),
      ...(item.interject ? { interject: item.interject } : {}),
    };
  }

  private qty(q: string, f: Frame, scaling: Scaling = "linear"): Amount {
    const amount = (qty: Quantity, uncertain: boolean): Amount => (uncertain ? { qty, uncertainQty: true } : { qty });
    const uncertainParam = (name: string, value: Quantity) => {
      const param = f.impl.params[name];
      return f.uncertainScale || !param || !knownScale(value, parseQuantity(param.default), param.step);
    };
    if (q.startsWith("$")) {
      const name = q.slice(1);
      const v = f.quantities.get(name);
      if (!v) throw new Error(`${f.impl.id}: unknown param ${q}`);
      return amount(f.shownDemand?.name === name ? f.shownDemand.qty : v, uncertainParam(name, v));
    }
    const rate = parseRate(q);
    if (rate) {
      const match = [...f.quantities].find(([, qty]) => rateTerm(qty)?.unit === rate.per);
      const per = match && rateTerm(match[1]);
      if (!match || !per) throw new Error(`${f.impl.id}: no param counted in ${rate.per} for ${q}`);
      return amount(scaled(rate.qty, per.lo, f.approx || per.approx), uncertainParam(...match));
    }
    return amount(scaled(parseQuantity(q), f.factor, f.approx, scaling), scaling !== "fixed" && f.uncertainScale);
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
  return nearest(exp, (n) => n.node.kind === "op", sourcesOf);
}

/**
 * The shares drawn through bound inputs or other pass-throughs. An op consumes the food,
 * and ordering edges carry none. Keep separate portions even when they came from one op.
 * @experimental
 */
export function nearestPortions(exp: Expansion): (path: string) => readonly string[] {
  return nearest(
    exp,
    (n) => n.batch !== undefined,
    (n) => (n.node.kind === "op" ? [] : n.inputs.map((e) => nodeOfRef(e.from))),
  );
}

function nearest(exp: Expansion, matches: (n: XNode) => boolean, edges: (n: XNode) => string[]) {
  const byPath = new Map(exp.nodes.map((n) => [n.path, n]));
  const memo = new Map<string, readonly string[]>();
  const visit = (path: string, seen: Set<string>): readonly string[] => {
    const n = byPath.get(path);
    if (n && matches(n)) return [path];
    const known = memo.get(path);
    if (known) return known;
    if (seen.has(path)) return [];
    seen.add(path);
    const out = n ? [...new Set(edges(n).flatMap((p) => visit(p, seen)))] : [];
    memo.set(path, out);
    return out;
  };
  return (path: string) => visit(path, new Set());
}

/** Rounds up to a whole number of steps (at least one); the same object when it is already whole. */
function roundUp(q: Quantity, step: Quantity): Quantity {
  const r = quantityRatio(q, step);
  if (!r) return q;
  const n = ceil(r);
  if (cmp(n, r) === 0 && cmp(n, ZERO) > 0) return q;
  return scaleQuantity(step, cmp(n, ONE) < 0 ? ONE : n);
}

/** The declaration on a port already selected by portFor. */
function producedAt(child: Implementation, port: string) {
  return child.produces.find((p) => p.port === port)!;
}

function stateValue(name: string, param: Implementation["params"][string], state: Readonly<Record<string, string>>) {
  return state[stateKey(name, param.of)] ?? param.default;
}

function stateProduct(of: string): string {
  return of.slice(0, of.lastIndexOf("."));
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

/** Check what is made after rounding, but show the demand in the caller's units. */
function appliesIssues(
  impl: Implementation,
  name: string,
  measure: Quantity,
  made: Quantity,
  demand = measure,
): string[] {
  const bounds = impl.applies?.[name];
  const makes = made === measure ? "" : ` (makes ${formatQuantity(made)})`;
  return [
    bounds?.min && compareQuantities(made, parseQuantity(bounds.min))! < 0
      ? `${formatQuantity(demand)}${makes} is below its min ${bounds.min}`
      : "",
    bounds?.max && compareQuantities(made, parseQuantity(bounds.max))! > 0
      ? `${formatQuantity(demand)}${makes} is above its max ${bounds.max}`
      : "",
  ].filter(Boolean);
}

function stateIssue(lib: Library, product: string, key: string, value: string) {
  const values = lib.products.get(product)?.state?.[key]?.values;
  return values && !values.includes(value) ? `unknown state ${key}=${value}` : undefined;
}

/** Check the operands before taking a ratio or rounding a demand to a whole step. */
function knownScale(asked: Quantity, base: Quantity, step?: string) {
  if (!isPointQuantity(asked) || !isPointQuantity(base) || !quantityRatio(asked, base)) return false;
  if (!step) return true;
  const increment = parseQuantity(step);
  return isPointQuantity(increment) && !!quantityRatio(asked, increment);
}

function initParams(lib: Library, impl: Implementation, overrides: Readonly<Record<string, string>>, issues: string[]) {
  let factor: Rational = ONE;
  let uncertainScale = false;
  let rounded: { param: string; asked: Quantity; made: Quantity } | undefined;
  const quantities = new Map<string, Quantity>();
  const state: Record<string, string> = {};

  function setQuantity(name: string, asked: Quantity, made = asked) {
    quantities.set(name, made);
    for (const issue of appliesIssues(impl, name, asked, made)) issues.push(`param ${name}=${issue}`);
  }

  for (const [k, p] of Object.entries(impl.params)) {
    const override = Object.hasOwn(overrides, k) ? overrides[k] : undefined;
    if (p.kind === "state") {
      const problem =
        p.of && override !== undefined ? stateIssue(lib, stateProduct(p.of), stateKey(k, p.of), override) : undefined;
      if (problem) issues.push(`param ${k}: ${problem}`);
      state[k] = problem ? p.default : (override ?? p.default);
      continue;
    }
    if (override === undefined) continue;
    const asked = parseQuantity(override);
    const paramDefault = parseQuantity(p.default);
    if (!knownScale(asked, paramDefault, p.step)) uncertainScale = true;
    const askedRatio = quantityRatio(asked, paramDefault);
    if (askedRatio === undefined) {
      issues.push(`param ${k}=${override} not comparable with default ${p.default}`);
      continue;
    }
    if (cmp(askedRatio, ZERO) === 0) {
      uncertainScale = true;
      issues.push(`param ${k}=${override} is not above zero`);
      continue;
    }
    const made = p.step ? roundUp(asked, parseQuantity(p.step)) : asked;
    if (made !== asked) rounded = { param: k, asked, made };
    factor = quantityRatio(made, paramDefault) ?? askedRatio;
    setQuantity(k, asked, made);
  }
  // Without an override, use the same output or input measure as a parent recipe.
  const demand = quantities.size ? undefined : (demandParam(impl, "after") ?? demandParam(impl, "before"));
  for (const [k, p] of Object.entries(impl.params)) {
    if (p.kind === "state" || quantities.has(k)) continue;
    const base = parseQuantity(p.default);
    if (k === demand?.[0] && !knownScale(base, base, p.step)) uncertainScale = true;
    setQuantity(k, scaled(base, factor, false));
  }
  for (const name of Object.keys(overrides)) {
    if (!Object.hasOwn(impl.params, name)) issues.push(`unknown param ${name}`);
  }
  return { factor, quantities, state, rounded, uncertainScale };
}

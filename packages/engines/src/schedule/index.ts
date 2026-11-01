/**
 * schedule v0 (#25): backward list scheduling from the deadline for one cook. @experimental
 *
 * Model (domain model › Cook › Schedule, settled in #24 and #123):
 * - times are integer seconds relative to the deadline T = 0 (negative = before serving);
 * - each op is a task with its typical duration (the middle of a range); the cook is a resource with
 *   100% capacity (`active` 100%, `passive` 0%; `intermittent` 0% until #31, with an issue);
 * - each equipment slot an op uses takes units from the first pool of the kitchen's items that can
 *   serve it (count × holds), only while the op runs (vessel occupancy is #27);
 * - data and `after` edges are finish-to-start; an edge's wait stays within the producer's storage
 *   `max` (`0 s` forbids waiting), and ops joined by no-wait edges are placed as one rigid group;
 * - the root's outputs are ready by T, within their own storage.
 *
 * Algorithm: groups are placed in reverse topological order, each as late as its placed consumers,
 * the deadline, and the resources allow. The latest feasible start is always the upper bound or just
 * before a placed task starts, so those are the only candidates. Among ready groups, a priority rule
 * picks which one gets the latest slot:
 * - `perishable`: the shortest storage limit on its outgoing edges first (short waits: F);
 * - `critical`: the longest chain of work before it first (a late first step: S).
 * Ties go to the smaller node path, so the result is deterministic. Relaxed mode then looks for the
 * latest slot (in 1-minute steps, up to 12 h earlier, within storage limits and the window) that keeps
 * every 20-minute window's cook load at or under 70%, and falls back to the plain latest slot. Both
 * rules run; the timeline keeps the better by the mode's goals in order, with the settled tolerance.
 */
import { type Implementation, type Quantity, type StorageEntry, parsePer, parseQuantity, termToBase } from "@honestonions/recipe-schema";
import { type EquipmentRegistry, type Expansion, type Library, type ResolvedEquipment, type XNode, canServe, slotTypes, storageOf } from "../core/index.ts";
import { fmt } from "./fmt.ts";

export { fmt } from "./fmt.ts";
export { clock, renderTimeline } from "./text.ts";

export type Mode = "jit" | "relaxed";

export interface ScheduleOptions {
  readonly mode?: Mode;
  /** The kitchen, resolved (#63), and the registry that says which types serve which slots. Without it, equipment is unconstrained. */
  readonly equipment?: { readonly kitchen: ResolvedEquipment; readonly registry: EquipmentRegistry };
  /** One availability window [start, 0]: no step with a cook load should start before `start`. */
  readonly available?: readonly [number, number];
}

export interface Task {
  /** Expanded node path. */
  readonly node: string;
  readonly start: number;
  readonly end: number;
  /** Share of the cook, 0–100. */
  readonly load: number;
  /** Lanes: "cook" and the kitchen's equipment types this task occupies. */
  readonly resources: readonly string[];
  /** The duration's range in seconds; `max` absent when open-ended ("at least 4 h"). */
  readonly range: { readonly min: number; readonly max?: number };
}

export interface Goals {
  /** Freshness: the sum of wait ÷ storage max over edges with a finite, nonzero max. */
  readonly F: number;
  /** Span: seconds from the first step with a cook load to T. */
  readonly S: number;
  /** Overload: seconds of full attention above 70% in each 20-minute window (5-minute grid), summed. */
  readonly O: number;
}

export interface Timeline {
  readonly mode: Mode;
  readonly tasks: readonly Task[];
  readonly goals: Goals;
  readonly issues: readonly string[];
}

const GRID = 300;
const WINDOW = 1200;
const CEILING = 0.7;
const RELAXED_STEP = 60;
const RELAXED_REACH = 12 * 3600;

interface Need {
  readonly lane: string;
  readonly capacity: number;
  readonly units: number;
}

interface Edge {
  readonly op: string;
  /** The producer's storage limit on the wait, in seconds; undefined if unlimited. */
  readonly max: number | undefined;
}

interface Op {
  readonly x: XNode;
  readonly dur: number;
  readonly range: { readonly min: number; readonly max: number | undefined };
  readonly load: number;
  readonly needs: readonly Need[];
  readonly preds: Edge[];
  readonly succs: Edge[];
  /** Set when the op makes a root output: that output's storage limit. */
  deadline?: { readonly max: number | undefined };
}

interface Placed {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly load: number;
  readonly needs: readonly Need[];
}

export function schedule(exp: Expansion, lib: Library, opts: ScheduleOptions = {}): Timeline {
  const mode = opts.mode ?? "jit";
  const issues: string[] = [];
  const ops = buildOps(exp, lib, opts, issues);
  const forced = new Map<string, number>();
  const groups = buildGroups(ops, forced);
  let best: { placed: Placed[]; goals: Goals } | undefined;
  for (const rule of ["perishable", "critical"] as const) {
    const placed = place(ops, groups, rule, mode, opts.available?.[0]);
    const goals = measure(ops, placed);
    if (!best || compareGoals(mode, goals, best.goals) < 0) best = { placed, goals };
  }
  const { placed, goals } = best!;
  issues.push(...validate(ops, placed, forced));
  const windowStart = opts.available?.[0];
  const loaded = placed.filter((p) => p.load > 0 && p.end > p.start);
  if (windowStart !== undefined && loaded.length) {
    const first = Math.min(...loaded.map((p) => p.start));
    if (first < windowStart) issues.push(`doesn't fit the window: the first hands-on step starts ${fmt(-first)} before serving; the window opens ${fmt(-windowStart)} before`);
  }
  const tasks = placed
    .map((p): Task => {
      const { range } = ops.get(p.path)!;
      const lanes = [...(p.load > 0 ? ["cook"] : []), ...new Set(p.needs.map((n) => n.lane))];
      return { node: p.path, start: p.start, end: p.end, load: p.load, resources: lanes, range: range.max === undefined ? { min: range.min } : { min: range.min, max: range.max } };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.node, b.node));
  return { mode, tasks, goals, issues: [...new Set(issues)] };
}

/** Tolerance-lexicographic comparison in the mode's order: negative if `a` is better. */
export function compareGoals(mode: Mode, a: Goals, b: Goals): number {
  const order: (keyof Goals)[] = mode === "jit" ? ["F", "S"] : ["O", "F", "S"];
  for (const g of order) {
    const [x, y] = [a[g], b[g]];
    const tol = g === "F" ? 0.05 * Math.max(x, y) : Math.max(600, 0.05 * Math.max(x, y));
    if (Math.abs(x - y) > tol) return x - y;
  }
  return 0;
}

// ---- building the problem ----

function buildOps(exp: Expansion, lib: Library, opts: ScheduleOptions, issues: string[]): Map<string, Op> {
  const byPath = new Map(exp.nodes.map((n) => [n.path, n]));
  const ops = new Map<string, Op>();
  const pools = opts.equipment ? poolsOf(opts.equipment.kitchen) : undefined;
  const intermittent: string[] = [];
  const untimed: string[] = [];
  for (const x of exp.nodes) {
    if (x.node.kind !== "op") continue;
    const t = x.node.time;
    const cls = !t ? "active" : typeof t.attention === "string" ? t.attention : t.attention.class;
    if (cls === "intermittent") intermittent.push(x.path);
    const r = t?.duration === undefined ? undefined : durationOf(x, t.duration, byPath, issues);
    if (!r) untimed.push(x.path);
    if (x.control?.length) issues.push(`${x.path}: control edges aren't scheduled yet (#28)`);
    const needs = pools && opts.equipment ? needsOf(x, lib, opts.equipment.registry, pools, issues) : [];
    ops.set(x.path, { x, dur: r?.typ ?? 0, range: { min: r?.min ?? 0, max: r ? r.max : 0 }, load: cls === "active" ? 100 : 0, needs, preds: [], succs: [] });
  }
  if (intermittent.length) issues.push(`${intermittent.length} intermittent step(s) are treated as hands-off until #31: ${intermittent.join(", ")}`);
  if (untimed.length) issues.push(`${untimed.length} step(s) have no duration and take no time: ${untimed.join(", ")}`);

  // Op predecessors through non-op nodes (shared-batch portions, pass-throughs).
  const memo = new Map<string, string[]>();
  const opPreds = (path: string, seen = new Set<string>()): string[] => {
    if (ops.has(path)) return [path];
    if (memo.has(path)) return memo.get(path)!;
    if (seen.has(path)) return [];
    seen.add(path);
    const n = byPath.get(path);
    const out = n ? [...new Set(sources(n).flatMap((p) => opPreds(p, seen)))] : [];
    memo.set(path, out);
    return out;
  };
  const limit = (p: string) => limitOf(storageFor(ops.get(p)!.x, lib));
  for (const op of ops.values()) {
    for (const p of new Set(sources(op.x).flatMap((f) => opPreds(f)))) {
      if (p === op.x.path) continue;
      const max = limit(p);
      op.preds.push({ op: p, max });
      ops.get(p)!.succs.push({ op: op.x.path, max });
    }
  }
  for (const out of new Set(Object.values(exp.outputs))) {
    for (const p of opPreds(out.split(".")[0]!)) ops.get(p)!.deadline = { max: limit(p) };
  }
  return ops;
}

const sources = (n: XNode) => [...n.inputs.map((e) => e.from.split(".")[0]!), ...n.after];

/** Seconds: typical (the middle of a range), min, and max (undefined when open-ended). */
function durationOf(x: XNode, d: string | Record<string, string>, byPath: Map<string, XNode>, issues: string[]) {
  if (typeof d === "string") return span(d);
  const by = d["by"];
  let text = d["batch"];
  if (by !== undefined) {
    const keys = Object.keys(d).filter((k) => k !== "by" && k !== "per" && k !== "batch");
    const pick = x.state[by];
    text = pick !== undefined ? d[pick] : undefined;
    if (text === undefined) {
      issues.push(`${x.path}: no duration for ${by}=${pick ?? "(unset)"}; using ${keys[0]}`);
      text = d[keys[0]!];
    }
  }
  const base = text === undefined ? undefined : span(text);
  const per = d["per"];
  if (!base || per === undefined) return base;
  const amount = amountIn(x, parseQuantity(per), byPath);
  if (amount === undefined) {
    issues.push(`${x.path}: no input to measure against ${per}; using one unit's time`);
    return base;
  }
  // Batched ("per" capacity with a "batch" time): whole batches. Linear ("per" amount): proportional. Pipelining is #31.
  const k = d["batch"] !== undefined ? Math.max(1, Math.ceil(amount - 1e-9)) : amount;
  return { min: Math.round(base.min * k), typ: Math.round(base.typ * k), max: base.max === undefined ? undefined : Math.round(base.max * k) };
}

function span(text: string): { min: number; typ: number; max: number | undefined } | undefined {
  let min = 0;
  let typ = 0;
  let max: number | undefined = 0;
  for (const t of parseQuantity(text).terms) {
    const b = termToBase(t);
    if (!b || b.key !== "time") return undefined;
    const lo = num(b.lo);
    const hi = b.hi ? num(b.hi) : lo;
    if (t.bound === ">=") {
      min += lo;
      typ += lo;
      max = undefined;
    } else if (t.bound === "<=") {
      typ += lo;
      if (max !== undefined) max += lo;
    } else {
      min += lo;
      typ += (lo + hi) / 2;
      if (max !== undefined) max += hi;
    }
  }
  return { min: Math.round(min), typ: Math.round(typ), max: max === undefined ? undefined : Math.round(max) };
}

/** How many `per` the op's first comparable input amounts to (middles of ranges). */
function amountIn(x: XNode, per: Quantity, byPath: Map<string, XNode>): number | undefined {
  const mid = (q: Quantity) => {
    const b = q.terms.length === 1 ? termToBase(q.terms[0]!) : undefined;
    return b && { key: b.key, v: (num(b.lo) + num(b.hi ?? b.lo)) / 2 };
  };
  const unit = mid(per);
  if (!unit || unit.v === 0) return undefined;
  for (const e of x.inputs) {
    const q = e.qty !== undefined && e.qty !== "remainder" ? e.qty : byPath.get(e.from.split(".")[0]!)?.qty;
    const m = q && mid(q);
    if (m && m.key === unit.key) return m.v / unit.v;
  }
  return undefined;
}

function poolsOf(kitchen: ResolvedEquipment) {
  const pools = new Map<string, number>();
  for (const item of kitchen.items) pools.set(item.type, (pools.get(item.type) ?? 0) + (item.holds === "unlimited" ? Infinity : item.count * item.holds));
  return pools;
}

function needsOf(x: XNode, lib: Library, reg: EquipmentRegistry, pools: Map<string, number>, issues: string[]): Need[] {
  if (x.node.kind !== "op") return [];
  const impl = lib.implementations.get(x.impl);
  const prefix = x.path.slice(0, x.path.lastIndexOf("/") + 1);
  const units = new Map<string, { n: number; slots: string[] }>();
  for (const slot of x.node.uses ?? []) {
    const spec = impl?.equipment?.[slot];
    if (!impl || !spec) continue;
    const types = slotTypes(spec).filter((t) => reg.byName.has(t));
    if (!types.length || types.every((t) => reg.byName.get(t)!.consumable)) continue;
    const lane = [...pools.keys()].find((have) => types.some((t) => canServe(reg, have, t)));
    if (!lane) {
      issues.push(`${prefix}${slot}: the kitchen has no ${types.join(" or ")}`);
      continue;
    }
    const u = units.get(lane) ?? { n: 0, slots: [] };
    units.set(lane, { n: u.n + slotCount(spec["count"], impl, x), slots: [...u.slots, slot] });
  }
  return [...units].map(([lane, { n, slots }]) => {
    const capacity = pools.get(lane)!;
    if (n > capacity) issues.push(`${slots.map((s) => prefix + s).join(", ")}: needs ${n} ${lane}, the kitchen has ${capacity}`);
    return { lane, capacity, units: Math.min(n, capacity) };
  });
}

function slotCount(count: unknown, impl: Implementation, x: XNode): number {
  if (typeof count !== "string") return 1;
  const per = parsePer(count);
  if (!per) return Math.max(1, Math.ceil(num(parseQuantity(count).terms[0]!.lo)));
  const param = Object.values(impl.params).find((p) => p.kind !== "state" && parseQuantity(p.default).terms[0]?.unit === per.per);
  const value = param ? num(parseQuantity(param.default).terms[0]!.lo) * num(x.factor) : 1;
  return Math.max(1, Math.ceil(num(per.count) * value - 1e-9));
}

/** The producer's storage: its own, else its Implementation output's, else the Product's. */
function storageFor(p: XNode, lib: Library): readonly StorageEntry[] | undefined {
  if (p.node.kind === "op" && p.node.storage) return p.node.storage;
  const impl = lib.implementations.get(p.impl);
  const local = p.path.slice(p.path.lastIndexOf("/") + 1);
  const port = impl && Object.entries(impl.outputs).find(([, o]) => o.from.split(".")[0] === local)?.[0];
  if (!impl || !port) return undefined;
  const product = impl.produces.find((x) => x.port === port)?.product;
  return impl.outputs[port]!.storage ?? (product ? storageOf(lib, product) : undefined);
}

/** As made if listed, else the most lenient condition (choosing and entering a condition is #30). */
function limitOf(storage: readonly StorageEntry[] | undefined): number | undefined {
  if (!storage) return undefined;
  const asMade = storage.find((s) => !s.condition);
  if (asMade) return asMade.max === undefined ? undefined : seconds(asMade.max);
  const maxes = storage.flatMap((s) => (s.max === undefined ? [] : [seconds(s.max)]));
  return maxes.length ? Math.max(...maxes) : undefined;
}

const seconds = (q: string) => span(q)?.typ ?? 0;

// ---- rigid groups: ops joined by no-wait edges move together ----

interface Group {
  /** Member path → offset of its start from the group's anchor (the group's latest end). */
  readonly offsets: ReadonlyMap<string, number>;
  readonly key: string;
}

/**
 * Components of no-wait edges, each laid out by a small backward placement of its own: every member as
 * late as its in-group consumers and the cook and equipment allow. Waits the layout can't avoid (a
 * no-wait output with other no-wait steps between it and its consumer) are recorded in `forced`, as
 * the least that edge can wait.
 */
function buildGroups(ops: Map<string, Op>, forced: Map<string, number>): Group[] {
  const seen = new Set<string>();
  const groups: Group[] = [];
  for (const path of [...ops.keys()].sort(cmpStr)) {
    if (seen.has(path)) continue;
    const members = new Set([path]);
    const queue = [path];
    while (queue.length) {
      const op = ops.get(queue.shift()!)!;
      for (const e of [...op.succs, ...op.preds]) if (e.max === 0 && !members.has(e.op)) members.add(e.op), queue.push(e.op);
    }
    const local = new Map<string, Placed>();
    while (local.size < members.size) {
      const next = [...members].filter((p) => !local.has(p) && ops.get(p)!.succs.every((s) => !members.has(s.op) || local.has(s.op))).sort(cmpStr)[0]!;
      const op = ops.get(next)!;
      const upper = Math.min(0, ...op.succs.filter((s) => members.has(s.op)).map((s) => local.get(s.op)!.start)) - op.dur;
      const placed = [...local.values()];
      const start = [upper, ...placed.map((x) => x.start - op.dur)].filter((c) => c <= upper).sort((a, b) => b - a).find((c) => free(placed, c, c + op.dur, op))!;
      local.set(next, { path: next, start, end: start + op.dur, load: op.load, needs: op.needs });
    }
    const top = Math.max(...[...local.values()].map((x) => x.end));
    for (const [p, x] of local) for (const s of ops.get(p)!.succs) if (local.has(s.op)) forced.set(`${p}→${s.op}`, local.get(s.op)!.start - x.end);
    for (const p of members) seen.add(p);
    groups.push({ offsets: new Map([...local].map(([p, x]) => [p, x.start - top])), key: [...members].sort(cmpStr)[0]! });
  }
  return groups;
}

// ---- placement ----

function place(ops: Map<string, Op>, groups: readonly Group[], rule: "perishable" | "critical", mode: Mode, windowStart: number | undefined): Placed[] {
  const groupOf = new Map<string, Group>();
  for (const g of groups) for (const p of g.offsets.keys()) groupOf.set(p, g);
  const head = heads(ops);
  const groupHead = (g: Group) => Math.max(...[...g.offsets].map(([p, off]) => head.get(p)! + off));
  const perish = (g: Group) =>
    Math.min(Infinity, ...[...g.offsets.keys()].flatMap((p) => [...ops.get(p)!.succs.filter((s) => groupOf.get(s.op) !== g).map((s) => s.max ?? Infinity), ops.get(p)!.deadline?.max ?? Infinity]).filter((m) => m > 0));
  const priority = (g: Group): number[] => (rule === "perishable" ? [perish(g), -groupHead(g)] : [-groupHead(g)]);

  const placed = new Map<string, Placed>();
  const done = new Set<Group>();
  while (done.size < groups.length) {
    const ready = groups.filter((g) => !done.has(g) && [...g.offsets.keys()].every((p) => ops.get(p)!.succs.every((s) => groupOf.get(s.op) === g || placed.has(s.op))));
    if (!ready.length) throw new Error("schedule: cycle among groups");
    ready.sort((a, b) => cmpNums(priority(a), priority(b)) || cmpStr(a.key, b.key));
    const g = ready[0]!;
    const members = [...g.offsets].map(([p, off]) => ({ op: ops.get(p)!, off }));
    let upper = Infinity;
    let lower = -Infinity;
    for (const { op, off } of members) {
      if (!op.succs.length || op.deadline) upper = Math.min(upper, -off - op.dur);
      if (op.deadline?.max !== undefined) lower = Math.max(lower, -op.deadline.max - off - op.dur);
      for (const s of op.succs) {
        if (groupOf.get(s.op) === g) continue;
        const cs = placed.get(s.op)!.start;
        upper = Math.min(upper, cs - off - op.dur);
        if (s.max !== undefined) lower = Math.max(lower, cs - s.max - off - op.dur);
      }
    }
    const all = [...placed.values()];
    const fits = (anchor: number) => members.every(({ op, off }) => free(all, anchor + off, anchor + off + op.dur, op));
    const candidates = [...new Set([upper, ...all.flatMap((x) => members.map(({ op, off }) => x.start - op.dur - off))])].filter((c) => c <= upper).sort((a, b) => b - a);
    let anchor = candidates.find(fits)!;
    if (mode === "relaxed" && members.some((m) => m.op.load > 0)) {
      const steps = Array.from({ length: RELAXED_REACH / RELAXED_STEP + 1 }, (_, i) => upper - i * RELAXED_STEP);
      const inWindow = (c: number) => windowStart === undefined || members.every(({ op, off }) => op.load === 0 || c + off >= windowStart);
      const calm = [...new Set([...candidates, ...steps])]
        .filter((c) => c <= upper && c >= lower && inWindow(c))
        .sort((a, b) => b - a)
        .find((c) => fits(c) && headroom(all, members.map(({ op, off }) => ({ start: c + off, end: c + off + op.dur, load: op.load }))));
      if (calm !== undefined) anchor = calm;
    }
    for (const { op, off } of members) placed.set(op.x.path, { path: op.x.path, start: anchor + off, end: anchor + off + op.dur, load: op.load, needs: op.needs });
    done.add(g);
  }
  return [...placed.values()];
}

/** Longest chain of typical durations before each op starts. */
function heads(ops: Map<string, Op>): Map<string, number> {
  const memo = new Map<string, number>();
  const visit = (p: string): number => {
    const known = memo.get(p);
    if (known !== undefined) return known;
    memo.set(p, 0);
    const v = Math.max(0, ...ops.get(p)!.preds.map((q) => visit(q.op) + ops.get(q.op)!.dur));
    memo.set(p, v);
    return v;
  };
  for (const p of ops.keys()) visit(p);
  return memo;
}

/** Whether [start, end) fits the cook and every pool the op needs, given what's placed. */
function free(placed: readonly Placed[], start: number, end: number, op: { readonly load: number; readonly needs: readonly Need[] }): boolean {
  if (end <= start) return true;
  const over = placed.filter((x) => x.start < end && x.end > start && x.end > x.start);
  if (!over.length) return true;
  const points = [start, ...over.map((x) => x.start).filter((s) => s > start)];
  for (const t of points) {
    const at = over.filter((x) => x.start <= t && x.end > t);
    if (op.load > 0 && at.reduce((s, x) => s + x.load, 0) + op.load > 100) return false;
    for (const need of op.needs) {
      const used = at.reduce((s, x) => s + x.needs.filter((n) => n.lane === need.lane).reduce((a, n) => a + n.units, 0), 0);
      if (used + need.units > need.capacity) return false;
    }
  }
  return true;
}

interface Span {
  readonly start: number;
  readonly end: number;
  readonly load: number;
}

/** Relaxed: every 20-minute window the new tasks touch stays at or under 70% of the cook. */
function headroom(placed: readonly Placed[], added: readonly Span[]): boolean {
  const loaded = added.filter((a) => a.load > 0 && a.end > a.start);
  if (!loaded.length) return true;
  const all: Span[] = [...placed.filter((p) => p.load > 0), ...loaded];
  const from = Math.floor((Math.min(...loaded.map((a) => a.start)) - WINDOW) / GRID) * GRID;
  const to = Math.max(...loaded.map((a) => a.end));
  for (let w = from; w < to; w += GRID) if (loadIn(all, w, w + WINDOW) > CEILING * WINDOW * 100) return false;
  return true;
}

const loadIn = (tasks: readonly Span[], a: number, b: number) => tasks.reduce((s, t) => s + t.load * Math.max(0, Math.min(b, t.end) - Math.max(a, t.start)), 0);

// ---- goals and validation ----

function measure(ops: Map<string, Op>, placed: readonly Placed[]): Goals {
  const at = new Map(placed.map((p) => [p.path, p]));
  let F = 0;
  for (const op of ops.values()) {
    const me = at.get(op.x.path)!;
    for (const s of op.succs) if (s.max) F += (at.get(s.op)!.start - me.end) / s.max;
    if (op.deadline?.max) F += -me.end / op.deadline.max;
  }
  const loaded = placed.filter((p) => p.load > 0 && p.end > p.start);
  const S = loaded.length ? -Math.min(...loaded.map((p) => p.start)) : 0;
  let O = 0;
  if (loaded.length) {
    const from = Math.floor((Math.min(...loaded.map((p) => p.start)) - WINDOW) / GRID) * GRID;
    for (let w = from; w < 0; w += GRID) O += Math.max(0, loadIn(loaded, w, w + WINDOW) / 100 - CEILING * WINDOW);
  }
  return { F: Math.round(F * 1000) / 1000, S, O: Math.round(O) };
}

/** Hard-constraint violations: order, waits beyond storage (or beyond what a no-wait group forces), outputs not ready by T, and over-booked resources. */
function validate(ops: Map<string, Op>, placed: readonly Placed[], forced: ReadonlyMap<string, number>): string[] {
  const at = new Map(placed.map((p) => [p.path, p]));
  const out: string[] = [];
  for (const op of ops.values()) {
    const me = at.get(op.x.path)!;
    for (const s of op.succs) {
      const wait = at.get(s.op)!.start - me.end;
      const allowed = s.max === undefined ? undefined : Math.max(s.max, forced.get(`${op.x.path}→${s.op}`) ?? 0);
      if (wait < 0) out.push(`${s.op} starts before ${op.x.path} ends`);
      else if (allowed !== undefined && wait > allowed) out.push(`${op.x.path}: waits ${fmt(wait)} for ${s.op}, but keeps ${fmt(s.max!)}`);
    }
    if (op.deadline) {
      if (me.end > 0) out.push(`${op.x.path}: ends after serving`);
      else if (op.deadline.max !== undefined && -me.end > op.deadline.max) out.push(`${op.x.path}: ready ${fmt(-me.end)} before serving, but keeps ${fmt(op.deadline.max)}`);
    }
  }
  // Loads only rise when a task starts, so checking each task against those that started before it covers every instant.
  const order = [...placed].sort((a, b) => a.start - b.start || cmpStr(a.path, b.path));
  order.forEach((p, i) => {
    if (!free(order.slice(0, i), p.start, p.end, p)) out.push(`${p.path}: over-books the cook or equipment`);
  });
  return out;
}

/** Checks a timeline (e.g. one shifted or edited by hand) against the hard constraints. */
export function validateTimeline(exp: Expansion, lib: Library, timeline: Timeline, opts: ScheduleOptions = {}): string[] {
  const ops = buildOps(exp, lib, opts, []);
  const forced = new Map<string, number>();
  buildGroups(ops, forced);
  const placed = timeline.tasks.map((t): Placed => ({ path: t.node, start: t.start, end: t.end, load: t.load, needs: ops.get(t.node)?.needs ?? [] }));
  return validate(ops, placed, forced);
}

// ---- helpers ----

const num = (r: { readonly n: bigint; readonly d: bigint }) => Number(r.n) / Number(r.d);
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpNums = (a: readonly number[], b: readonly number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

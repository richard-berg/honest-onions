/**
 * schedule v0 (#25): backward list scheduling from the deadline for one cook. @experimental
 *
 * Model (domain model › Cook › Schedule, settled in #24 and #123):
 * - times are integer seconds relative to the deadline T = 0 (negative = before serving);
 * - each op is a task with its typical duration (the middle of a range); the cook is a resource with
 *   100% capacity (`active` 100%, `passive` 0%; `intermittent` the time per check over the check interval,
 *   from the op or its Technique in the lexicon, with an issue when neither says);
 * - with a Technique lexicon (`opts.lexicon`), an intermittent op's checks are spread evenly inside it and
 *   moved later where two would collide; without one, it takes no time and is reported as hands-off;
 * - each equipment slot an op uses takes units (count × holds) from the kitchen's items that can serve
 *   it, whatever their type, preferring the first, only while the op runs; a stateful slot (an oven)
 *   takes them from the first serving type only;
 * - a vessel (a type marked `vessel`) also holds a step's output until the next step that uses the same
 *   recipe slot and draws on it starts (#27). When placement as above leaves such a wait in a vessel
 *   another step needs, the rules run again keeping it free (#347); what still collides is reported;
 * - data and `after` edges are finish-to-start; an edge's wait stays within the producer's storage
 *   `max` (`0 s` forbids waiting), and ops joined by no-wait edges are placed as one rigid group;
 * - the limit is the as-made one. Only when that breaks a constraint are the rules run again letting each
 *   output wait in a listed condition that keeps it longer (make-ahead, #30), and that timeline wins if it
 *   breaks fewer; a task whose output waits past its as-made limit names the condition;
 * - a control edge pins an op to another's start (start-when, plus its `offset`) or end (finish-together);
 *   data edges win, and a pin the timeline can't meet is placed as close as they allow and reported;
 * - the root's outputs are ready by T, within their own storage;
 * - an interjected input (#135) is ready by its point in the running op, not by the op's start; each addition is a
 *   slice of the whole cook (15 s unless it says), adding nothing to an op that already takes it. Points are measured on
 *   the op's typical duration, except "before end", which follows the step when it stretches;
 * - stateful equipment (#26; a type with a `preheat` default: the oven) is tracked per item. An op's
 *   state on it is its `effects`, else its `settings`, else the one its recipe's preheats set (else
 *   "on"); ops sharing an item at once need the same state and fit its `holds` (racks). An op with
 *   `effects` changes the state itself (a `preheat` op takes the whole item, and comes before its
 *   recipe's steps at that state). Any other run of one state starts with an inferred preheat of the
 *   type's duration, with the item empty and no cook load, added after placement;
 * - the cook's availability windows (#310) are the times the cook is present: a step with a cook load
 *   lies wholly inside one window, and a passive step crosses a gap between windows only when it is
 *   safe to leave: every kitchen type it uses is unattended-safe and its Technique isn't never
 *   unattended. It must start and end when the cook is present, and it stretches from its typical
 *   duration up to its range's max to reach a window when its typical end lands in a gap. A step
 *   that placement can't fit is placed anyway, and reported.
 *
 * Algorithm: groups are placed in reverse topological order, each as late as its placed consumers,
 * the deadline, and the resources allow. The latest feasible start is always the upper bound, just
 * before a placed task starts, or against a window's edges, so those are the only candidates. Among
 * ready groups, a priority rule picks which one gets the latest slot:
 * - `perishable`: the shortest storage limit on its outgoing edges first (short waits: F);
 * - `critical`: the longest chain of work before it first (a late first step: S);
 * - `heat`: the longest hold on a stateful item first (a 24-hour bath), then as `perishable`, so short
 *   runs at other states fit around it and runs at the same state share it (#10).
 * Ties go to the smaller node path, so the result is deterministic. Relaxed mode then looks for the
 * latest slot (in 1-minute steps, up to 12 h earlier, within storage limits and the availability
 * windows) that keeps every 20-minute window's cook load at or under 70%, and falls back to the plain
 * latest slot. All rules run; the timeline that breaks the fewest hard constraints wins, then the
 * better by the mode's goals in order, with the settled tolerance. The runs that keep vessels free
 * place a held step right after what takes its food, and win only by breaking fewer constraints.
 */
import {
  type Implementation,
  type Interjection,
  type OpNode,
  type Quantity,
  type StorageEntry,
  ONE,
  eq,
  isCanonicalQuantity,
  isNamedUnit,
  parsePer,
  parseQuantity,
  termToBase,
} from "@honestonions/recipe-schema";
import {
  type EquipmentRegistry,
  type Expansion,
  type Library,
  type ResolvedEquipment,
  type XNode,
  canServe,
  isA,
  nearestOps,
  nodeOfRef,
  slotTypes,
  sourcesOf,
  storageOf,
  madeStorage,
} from "../core/index.ts";
import { fmt, setting } from "./fmt.ts";

export { fmt, setting } from "./fmt.ts";
export { clock, renderTimeline } from "./text.ts";
export { combineCooks, type PlannedCook } from "./cooks.ts";
export { stationDataOf } from "./stations.ts";

/** @experimental */
export type Mode = "jit" | "relaxed";

/**
 * [start, end] in seconds relative to serving; end ≤ 0.
 * @experimental
 */
export type Window = readonly [number, number];

/**
 * What the scheduler reads from a Technique lexicon; `Lexicon` from `@honestonions/techniques` fits.
 * @experimental
 */
export interface PollingLexicon {
  readonly contentId: string;
  readonly techniques: ReadonlyMap<
    string,
    {
      readonly polling?: { readonly every: string; readonly cost: string } | undefined;
      readonly never_unattended?: true | undefined;
      readonly attention?: "active" | "passive" | "intermittent" | undefined;
    }
  >;
}

/** @experimental */
export interface StationData {
  readonly stations: readonly { readonly id: string; readonly equipment: readonly string[] }[];
  /** Default move time, a quantity string ("~30 s"). */
  readonly move: string;
  /** Default hand-wash time. */
  readonly wash: string;
  /** Raw Product ids. */
  readonly rawProducts: readonly string[];
  /** Technique ids whose steps keep the cook at their station. */
  readonly tetheredTechniques: readonly string[];
}

/** @experimental */
export interface ScheduleOptions {
  readonly mode?: Mode;
  /** The kitchen, resolved (#63), and the registry that says which types serve which slots. Without it, equipment is unconstrained. */
  readonly equipment?: { readonly kitchen: ResolvedEquipment; readonly registry: EquipmentRegistry };
  /** When the cook is present, as [start, end] pairs in seconds relative to serving: hands-on steps lie inside one window, and a passive step crosses a gap only when it is safe to leave. */
  readonly available?: readonly Window[];
  /** The Technique lexicon whose polling defaults an intermittent step may take. Without it, intermittent steps are hands-off. */
  readonly lexicon?: PollingLexicon;
  /** Stations (#349, #395): where each step works, how long a move between them takes, and the tethered techniques. */
  readonly stations?: StationData;
  /** When each output is served, by output port: integer seconds relative to the deadline T = 0 (negative = before). An output not named is served at T. */
  readonly serveBy?: Readonly<Record<string, number>>;
}

/**
 * The station of the first used slot that has one.
 * @experimental
 */
export function stationOf(slots: readonly (readonly string[])[], data: StationData): string | undefined {
  for (const names of slots) {
    for (const name of names) {
      const station = data.stations.find((s) => s.equipment.includes(name));
      if (station !== undefined) return station.id;
    }
  }
  return undefined;
}

/** The station of the slot types of the equipment a step uses, in order. */
function stationFor(x: XNode, lib: Library, data: StationData): string | undefined {
  if (x.node.kind !== "op") return undefined;
  const impl = lib.implementations.get(x.impl);
  if (!impl) return undefined;
  const slots = (x.node.uses ?? []).flatMap((slot) => {
    const spec = impl.equipment?.[slot];
    return spec === undefined ? [] : [slotTypes(spec)];
  });
  return stationOf(slots, data);
}

/** Whether an op's direct inputs reach a raw Product leaf through non-op nodes only (#422). */
function takesRaw(x: XNode, byPath: ReadonlyMap<string, XNode>, lib: Library, stations: StationData): boolean {
  const stack = x.inputs.map((e) => nodeOfRef(e.from));
  const seen = new Set<string>();
  while (stack.length) {
    const path = stack.pop();
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    const source = byPath.get(path);
    if (source === undefined || source.node.kind === "op") continue;
    if (source.inputs.length) {
      for (const e of source.inputs) stack.push(nodeOfRef(e.from));
      continue;
    }
    const product = source.product;
    if (product !== undefined && stations.rawProducts.some((raw) => isA(lib, product, raw))) return true;
  }
  return false;
}

/** @experimental */
export interface Task {
  /** Expanded node path. */
  readonly node: string;
  readonly start: number;
  readonly end: number;
  /** Share of the cook, 0–100. */
  readonly load: number;
  /** Lanes: "cook" and the kitchen's equipment types this task occupies; stateful items are numbered when the kitchen has several ("oven 2"). */
  readonly resources: readonly string[];
  /** The duration's range in seconds; `max` absent when open-ended ("at least 4 h"). */
  readonly range: { readonly min: number; readonly max?: number };
  /** The state each stateful resource is in for this task, by resource: `{ oven: "375 [degF]" }`. */
  readonly settings?: Readonly<Record<string, string>>;
  /** Added by the scheduler, not a step of the recipe: a preheat or a temperature change. */
  readonly inferred?: true;
  /** The step says nothing about time, and its attention is the Technique's default from the lexicon. */
  readonly defaulted?: true;
  /** How long the output may wait, in seconds, when that limit is imputed (no storage max written) and the output does wait. */
  readonly imputedKeep?: number;
  /** The listed storage condition the output waits in, when it waits longer than it keeps as made. */
  readonly stored?: string;
  /** When the cook checks an intermittent step, in seconds relative to serving, ascending: spread evenly inside it, then moved later where two checks would collide. */
  readonly polls?: readonly number[];
  /** When food enters the running step, in time order; `from` is the expanded path it comes from. */
  readonly additions?: readonly Addition[];
}

/** @experimental */
export interface Addition {
  readonly from: string;
  /** Seconds relative to serving. */
  readonly at: number;
  /** The cook's seconds. */
  readonly cost: number;
}

/** @experimental */
export interface Goals {
  /** Freshness: the sum of wait ÷ storage max over edges with a finite, nonzero max. */
  readonly F: number;
  /** Span: seconds from the first step with a cook load to T. */
  readonly S: number;
  /** Overload: seconds of full attention above 70% in each 20-minute window (5-minute grid), summed. */
  readonly O: number;
}

/** @experimental */
export interface Timeline {
  readonly mode: Mode;
  readonly tasks: readonly Task[];
  readonly goals: Goals;
  readonly issues: readonly string[];
  /** The content id of the Technique lexicon the schedule took its defaults from, when it had one. */
  readonly lexicon?: string;
}

/** @experimental */
export interface Progress {
  /** Seconds relative to serving, like Task.start. */
  readonly now: number;
  readonly done: readonly { readonly node: string; readonly start: number; readonly end: number }[];
  readonly running: readonly { readonly node: string; readonly start: number }[];
}

const GRID = 300;
const WINDOW = 1200;
const CEILING = 0.7;
const ADDITION_COST = 15;
const RELAXED_STEP = 60;
const RELAXED_REACH = 12 * 3600;

/** The time to walk between stations, in seconds; 0 when stations are absent or the move time isn't a time. */
const moveTime = (stations: StationData | undefined): number =>
  stations === undefined ? 0 : (span(stations.move)?.typ ?? 0);

/** The time to wash hands, in seconds; 0 when stations are absent or the wash time isn't a time. */
const washTime = (stations: StationData | undefined): number =>
  stations === undefined ? 0 : (span(stations.wash)?.typ ?? 0);

/** What an op needs of the kitchen for one recipe slot, before it is bound to types. */
interface Want {
  /** The slot's path. */
  readonly slot: string;
  /** The kitchen types that can serve it, the preferred first. */
  readonly lanes: readonly string[];
  readonly units: number;
}

/** The kitchen's items, per type: how many places each type has, and which types hold food between steps. */
interface Pools {
  readonly capacity: ReadonlyMap<string, number>;
  readonly vessels: ReadonlySet<string>;
}

/** Units taken of one kitchen type. */
interface Need {
  readonly lane: string;
  readonly capacity: number;
  readonly units: number;
  /** The recipe's vessel slots this need covers, by slot path, with each one's units. */
  readonly vessels?: ReadonlyMap<string, number>;
}

interface Edge {
  readonly op: string;
  /** The producer's storage limit on the wait, in seconds; undefined if unlimited. */
  readonly max: number | undefined;
  /** The limit is imputed: no storage max was written for it. */
  readonly imputed?: boolean;
  /** The food enters the consumer only while it runs, at these points; undefined when it is needed at the start. */
  readonly enters?: readonly Enter[];
  /** The state the consumer needs the food in when it starts ("temp 65-70 [degF]"), as its `in` item says (#29). */
  readonly requires?: readonly string[];
  /** When pipelining: seconds into the consumer when the producer's last item is needed ((n − 1) × cycle). */
  readonly pipelined?: number;
}

/** One input that interjects into an op. */
interface Enter {
  readonly from: string;
  readonly interject: Interjection;
}

/** A storage limit in seconds, and whether it was imputed (no max written) rather than authored. */
interface Limit {
  readonly max: number | undefined;
  readonly imputed: boolean;
}

/** An output's deadline: its storage limit and its serve-by time in seconds relative to T = 0. */
interface Deadline extends Limit {
  readonly at: number;
}

/** What an op needs of a stateful lane (an oven), as its slots say: the state (if named), whether it sets it, and how many places (racks). */
interface RawHeat {
  readonly lane: string;
  readonly state: string | undefined;
  readonly sets: boolean;
  /** A preheat: nothing else in the item while it heats. */
  readonly exclusive: boolean;
  readonly units: number;
}

interface HeatNeed extends RawHeat {
  readonly state: string;
  /** Room to keep empty before the op when it starts a run of its state: the type's preheat, or the recipe's own preheat if longer. */
  readonly lead: number;
}

/** A heat need bound to one item of the lane. */
interface Heat {
  readonly lane: string;
  readonly item: number;
  readonly state: string;
  readonly sets: boolean;
  readonly units: number;
  readonly lead: number;
}

/** A control edge from an op: start when the other op starts (+offset), or finish together with it. */
interface Control {
  readonly kind: "start-when" | "finish-together";
  /** The path of the op this edge names. */
  readonly op: string;
  /** start-when only: seconds after that op starts. */
  readonly offset: number;
}

/** A stateful lane: each item's holds, and the type's preheat duration. */
interface Stateful {
  readonly items: readonly number[];
  readonly preheat: { readonly min: number; readonly typ: number; readonly max: number | undefined };
}

type StatefulLanes = ReadonlyMap<string, Stateful>;

/** An intermittent op's polls: the seconds each check costs, and how many there are. */
interface Poll {
  readonly cost: number;
  readonly count: number;
}

interface Op {
  readonly x: XNode;
  dur: number;
  range: { readonly min: number; readonly max: number | undefined };
  load: number;
  readonly poll: Poll | undefined;
  /** The attention came from the lexicon, not the step. */
  readonly defaulted?: true;
  readonly needs: readonly Want[];
  heat: readonly HeatNeed[];
  /** Safe to leave while the cook is away (see `leaveSafe()`). */
  readonly safe: boolean;
  /** The inputs that interject into this op. */
  readonly enters: readonly Enter[];
  readonly preds: Edge[];
  readonly succs: Edge[];
  control: Control[];
  /** Set when the op makes a root output: that output's storage limit and serve-by time. */
  deadline?: Deadline;
  /** The longest a listed condition keeps the output, when that is longer than it keeps as made (#30). */
  ahead?: Limit;
  /** The output may wait that long: its edges and deadline carry `ahead` instead of the as-made limit. */
  stored?: true;
  /** Added by the scheduler, not a step of the recipe: a cleaning (#348). */
  readonly cleaning?: true;
  /** The station the step works at, when stations are given. */
  readonly station?: string | undefined;
  /** The step's technique keeps the cook at its station (#396). */
  readonly tethered?: true | undefined;
  /** The step handles a raw Product directly (#422). */
  readonly raw?: true | undefined;
}

interface Placed {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly load: number;
  readonly needs: readonly Need[];
  readonly heat: readonly Heat[];
  readonly inferred?: { readonly range: Task["range"] };
  /** A vessel kept for a waiting output, while placing: not a task. */
  readonly hold?: true;
  /** An addition to another task: a slice of the cook inside it. */
  readonly addition?: { readonly to: string; readonly from: string; readonly at: number; readonly cost: number };
  /** The station the step works at, when stations are given. */
  readonly station?: string | undefined;
  /** The step's technique keeps the cook at its station (#396). */
  readonly tethered?: true | undefined;
  /** The step handles a raw Product directly (#422). */
  readonly raw?: true | undefined;
}

/** Whether an expanded edge interjects. */
const interjects = <E extends { readonly interject?: Interjection | undefined }>(
  e: E,
): e is E & { readonly interject: Interjection } => e.interject !== undefined;

/** Seconds after an op's start at which the input enters, when the op takes `actual` seconds (`typical` as planned). */
function pointsOf(interject: Interjection, typical: number, actual: number): number[] {
  const clamp = (s: number) => Math.min(actual, Math.max(0, Math.round(s)));
  if ("for" in interject) return [clamp(actual - seconds(interject.for))];
  if ("every" in interject) {
    const every = seconds(interject.every);
    if (every <= 0) return [];
    return Array.from({ length: Math.floor(typical / every) }, (_, i) => clamp((i + 1) * every));
  }
  const terms = parseQuantity(interject.at).terms;
  const share = terms.every((t) => t.unit === "%");
  const [term] = terms;
  if (share && term) return [clamp((typical * (num(term.lo) + num(term.hi ?? term.lo))) / 200)];
  return [clamp(seconds(interject.at))];
}

/** When an edge's food is first and last needed, in seconds after the consumer starts: both 0 unless it interjects. */
function lagOf(edge: Edge, consumer: Op, actual: number): { readonly first: number; readonly last: number } {
  if (edge.pipelined !== undefined) {
    // A step held up by a late producer runs longer, and needs its last item that much later.
    const at = edge.pipelined + Math.max(0, actual - consumer.dur);
    return { first: at, last: at };
  }
  const points = (edge.enters ?? []).flatMap((e) => pointsOf(e.interject, consumer.dur, actual));
  return points.length ? { first: Math.min(...points), last: Math.max(...points) } : { first: 0, last: 0 };
}

/** An op's additions when it runs from `start` to `end`, as slices of the cook that fill what the op leaves free. */
function additionsOf(op: Op, start: number, end: number): Placed[] {
  return op.enters
    .flatMap((e) =>
      pointsOf(e.interject, op.dur, end - start).map((point) => {
        const cost = e.interject.cost === undefined ? ADDITION_COST : seconds(e.interject.cost);
        return { from: e.from, point, cost };
      }),
    )
    .sort((a, b) => a.point - b.point || cmpStr(a.from, b.from))
    .map(({ from, point, cost }, i): Placed => {
      // An addition due at the very end still happens inside the step.
      const at = Math.max(start, Math.min(start + point, end - cost));
      return {
        path: `${op.x.path}+${i + 1}`,
        start: at,
        end: at + cost,
        load: 100 - op.load,
        needs: [],
        heat: [],
        addition: { to: op.x.path, from, at, cost },
        station: op.station,
        tethered: op.tethered,
      };
    });
}

/** Problems with where an op's inputs interject: no additions at all, or a point past the step's duration. */
function additionIssues(path: string, dur: number, enters: readonly Enter[]): string[] {
  return enters.flatMap(({ from, interject }) => {
    if ("every" in interject && !pointsOf(interject, dur, dur).length)
      return [`${path}: ${from} is added every ${interject.every}, which never comes in a ${fmt(dur)} step`];
    const late =
      "for" in interject
        ? seconds(interject.for) > dur
        : "at" in interject &&
          parseQuantity(interject.at).terms.every((t) => t.unit !== "%") &&
          seconds(interject.at) > dur;
    const when = "for" in interject ? `for the last ${interject.for}` : "at" in interject ? `at ${interject.at}` : "";
    return late ? [`${path}: ${from} is added ${when}, past the step's ${fmt(dur)}`] : [];
  });
}

/** @experimental */
export function schedule(exp: Expansion, lib: Library, opts: ScheduleOptions = {}): Timeline {
  const mode = opts.mode ?? "jit";
  const windows = windowsOf(opts.available);
  const issues: string[] = [];
  const stateful = statefulLanes(opts);
  const built = buildOps(exp, lib, opts, stateful, issues);
  issues.push(...summaryIssues(built));
  const { pools } = built;
  const move = moveTime(opts.stations);
  const wash = washTime(opts.stations);
  const search = (ops: Map<string, Op>) => searchPlacements(ops, pools, mode, windows, stateful, move, wash);
  // Each variant of the ops gets its cleaning steps (#348) before it is placed.
  const cleaned = (o: Map<string, Op>) => addCleanings(o, opts, stateful);
  let raw = built.ops;
  let ops = cleaned(raw);
  let best = search(ops);
  const ahead = new Set([...raw.keys()].filter((p) => must(raw, p).ahead !== undefined));
  if (best.broken > 0 && ahead.size) {
    const keptRaw = keptAhead(raw, ahead);
    const kept = cleaned(keptRaw);
    const other = search(kept);
    if (other.broken < best.broken) [raw, ops, best] = [keptRaw, kept, other];
  }
  // Still broken: a recipe too long for the last window is made whole early and its output stored, not split (#388).
  if (best.broken > 0) {
    const stored = new Set([...raw.keys()].filter((p) => storageFor(must(raw, p).x, lib)?.some((e) => e.condition)));
    const wholeRaw = stored.size ? wholeAhead(raw, stored) : undefined;
    const whole = wholeRaw && cleaned(wholeRaw);
    const third = whole && search(whole);
    if (whole && third && third.broken < best.broken) [ops, best] = [whole, third];
  }
  const withTransitions = (steps: readonly Placed[]) => {
    const moves = movesFor(steps, move, windows);
    const washes = washesFor([...steps, ...moves], wash, move, windows);
    return [...steps, ...preheats(steps, stateful), ...moves, ...washes];
  };
  let { goals, forced } = best;
  let placed = withTransitions(best.placed);
  // `placedOps` is what `placed` was placed from: `ops`, plus the storage steps once they are placed too.
  let placedOps = ops;
  const plan = storagePlan(ops, placed, lib);
  if (plan.size) {
    const chosen = new Map([...plan].map(([path, p]) => [path, p.condition]));
    const stepped = withStorageSteps(limitedBy(ops, chosen, lib), plan, lib);
    const tried = search(stepped);
    const all = withTransitions(tried.placed);
    // The condition was chosen from the first placement, so the second has to choose the same one.
    const holds = [...plan].every(([path, p]) => storedIn(must(ops, path), ops, all, lib) === p.condition);
    // What appending the steps to the first placement would report.
    const appended: string[] = [];
    storageSteps(tasksStored(ops, placed, lib), ops, placed, lib, windows, appended);
    const before = validate(ops, placed, forced, stateful, windows).length + appended.length;
    if (holds && validate(stepped, all, tried.forced, stateful, windows).length <= before) {
      [goals, forced, placed, placedOps] = [tried.goals, tried.forced, all, stepped];
    }
  }
  issues.push(...validate(placedOps, placed, forced, stateful, windows));
  const windowStart = windows[0]?.[0];
  const loaded = placed.filter((p) => p.load > 0 && p.end > p.start);
  const added = additionsByTask(placed);
  if (windowStart !== undefined && loaded.length) {
    const first = Math.min(...loaded.map((p) => p.start));
    if (first < windowStart)
      issues.push(
        `doesn't fit the window: the first hands-on step starts ${fmt(-first)} before serving; the window opens ${fmt(-windowStart)} before`,
      );
  }
  const polls = pollTimes(placed, ops);
  const tasks = placed
    .filter((p) => !p.addition)
    .map((p): Task => {
      const range = p.inferred?.range ?? rangeOf(placedOps.get(p.path)!.range);
      // A placed storage step isn't a step of the recipe: it has no op of its own in `ops`.
      const own = p.inferred ? undefined : ops.get(p.path);
      const heat = p.heat.map((h) => [resourceOf(h, stateful), h.state] as const);
      const lanes = [
        ...(p.load > 0 ? ["cook"] : []),
        ...new Set([...p.needs.map((n) => n.lane), ...heat.map(([r]) => r)]),
      ];
      const keep = own ? imputedKeep(own, ops, placed) : undefined;
      const stored = own ? storedIn(own, ops, placed, lib, issues) : undefined;
      const checks = polls.get(p.path);
      return {
        node: p.path,
        start: p.start,
        end: p.end,
        load: p.load,
        resources: lanes,
        range,
        ...(heat.length ? { settings: Object.fromEntries(heat) } : {}),
        ...(!own || own.cleaning ? { inferred: true as const } : {}),
        ...(own?.defaulted ? { defaulted: true as const } : {}),
        ...(keep !== undefined ? { imputedKeep: keep } : {}),
        ...(stored !== undefined ? { stored } : {}),
        ...(checks !== undefined ? { polls: checks } : {}),
        ...(added.has(p.path) ? { additions: must(added, p.path) } : {}),
      };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.node, b.node));
  const chosen = new Map(tasks.flatMap((t) => (t.stored === undefined ? [] : [[t.node, t.stored] as const])));
  const fresh = chosen.size ? measure(limitedBy(ops, chosen, lib), placed) : goals;
  const appended = placedOps === ops ? storageSteps(tasks, ops, placed, lib, windows, issues) : [];
  const withSteps = [...tasks, ...appended].sort(
    (a, b) => a.start - b.start || a.end - b.end || cmpStr(a.node, b.node),
  );
  return {
    mode,
    tasks: withSteps,
    goals: { ...goals, F: fresh.F },
    issues: [...new Set(issues)],
    ...(opts.lexicon !== undefined ? { lexicon: opts.lexicon.contentId } : {}),
  };
}

/** The best timeline every priority rule finds for these ops: the fewest broken constraints, then the mode's goals. */
function searchPlacements(
  ops: Map<string, Op>,
  pools: Pools,
  mode: Mode,
  windows: readonly Window[],
  stateful: StatefulLanes,
  move: number,
  wash: number,
) {
  const forced = new Map<string, number>();
  const groups = buildGroups(ops, forced, pools);
  // A timeline that keeps its storage limits and resources beats one that doesn't; then the mode's goals decide.
  let best: { placed: Placed[]; goals: Goals; broken: number; keep: boolean; waits: boolean } | undefined;
  for (const keep of [false, true]) {
    // Keeping vessels free only matters when the plain placement left a wait in one that another step needs.
    if (keep && !best?.waits) break;
    for (const rule of ["perishable", "critical", "heat"] as const) {
      const placed = place(ops, groups, rule, mode, windows, stateful, pools, keep, move, wash);
      const moves = movesFor(placed, move, windows);
      const washes = washesFor([...placed, ...moves], wash, move, windows);
      const goals = measure(ops, [...placed, ...moves, ...washes]);
      const all = [...placed, ...preheats(placed, stateful), ...moves, ...washes];
      const broken = validate(ops, all, forced, stateful, windows).length;
      const waits = vesselProblems(ops, all, new Map(all.map((p) => [p.path, p]))).length > 0;
      // A run that keeps vessels free replaces a plain one only by breaking less.
      const tied = broken === best?.broken && keep === best.keep;
      if (!best || broken < best.broken || (tied && compareGoals(mode, goals, best.goals) < 0))
        best = { placed, goals, broken, keep, waits };
    }
  }
  if (!best) throw new Error("schedule: no placement rule ran");
  return { ...best, forced };
}

/** The ops with each output in `chosen` limited by the condition it was stored in, not the longest one listed (#374). */
function limitedBy(ops: ReadonlyMap<string, Op>, chosen: ReadonlyMap<string, string>, lib: Library): Map<string, Op> {
  const maxOf = (path: string): number | undefined => {
    const condition = chosen.get(path);
    const op = ops.get(path);
    const entry =
      condition === undefined || !op ? undefined : storageFor(op.x, lib)?.find((e) => e.condition === condition);
    return entry ? limitOfEntry(entry).max : undefined;
  };
  return new Map(
    [...ops].map(([path, op]): [string, Op] => {
      const mine = maxOf(path);
      if (mine === undefined) return [path, op];
      return [
        path,
        {
          ...op,
          succs: op.succs.map((e) => ({ ...e, max: mine })),
          ...(op.deadline ? { deadline: { ...op.deadline, max: mine } } : {}),
        },
      ];
    }),
  );
}

/** Where a stored output's written `enter` and `exit` steps go: the condition, and what the `exit` step comes before. */
interface Storing {
  readonly condition: string;
  /** The consumer's path; absent when the output is next needed at serving. */
  readonly before?: string;
}

/** Each stored output's condition in a timeline, as far as its placement says. */
function tasksStored(ops: Map<string, Op>, placed: readonly Placed[], lib: Library): Task[] {
  return placed.flatMap((p): Task[] => {
    const op = p.inferred ? undefined : ops.get(p.path);
    const stored = op ? storedIn(op, ops, placed, lib) : undefined;
    return stored === undefined
      ? []
      : [{ node: p.path, start: p.start, end: p.end, load: p.load, resources: [], range: { min: 0 }, stored }];
  });
}

/** The outputs a placement stores whose condition has steps to place; a pipelined output keeps none. */
function storagePlan(ops: Map<string, Op>, placed: readonly Placed[], lib: Library): Map<string, Storing> {
  const at = new Map(placed.map((p) => [p.path, p]));
  return new Map(
    tasksStored(ops, placed, lib).flatMap((t): [string, Storing][] => {
      const op = must(ops, t.node);
      const entry = storageFor(op.x, lib)?.find((e) => e.condition === t.stored);
      if (t.stored === undefined || !entry || !(entry.enter || entry.exit)) return [];
      if (op.succs.some((e) => e.pipelined !== undefined)) return [];
      const [first] = op.succs
        .filter((e) => !ops.get(e.op)?.cleaning)
        .map((e) => ({ path: e.op, start: must(at, e.op).start }))
        .sort((a, b) => a.start - b.start || cmpStr(a.path, b.path));
      const before = first && first.start <= (op.deadline?.at ?? Infinity) ? first.path : undefined;
      return [[t.node, { condition: t.stored, ...(before !== undefined ? { before } : {}) }]];
    }),
  );
}

/**
 * The ops with each planned output's written `enter` and `exit` steps as ops of their own (#383), so windows and the
 * cook's other work apply to them: the producer, at once `enter`, a wait within the condition's limit, then `exit` at
 * once before the first consumer (or serving). Each takes its least duration, and its load is its attention.
 */
function withStorageSteps(
  ops: ReadonlyMap<string, Op>,
  plan: ReadonlyMap<string, Storing>,
  lib: Library,
): Map<string, Op> {
  const out = new Map([...ops].map(([p, o]): [string, Op] => [p, { ...o, preds: [...o.preds], succs: [...o.succs] }]));
  for (const [path, { condition, before }] of [...plan].sort((a, b) => cmpStr(a[0], b[0]))) {
    const producer = must(out, path);
    const entry = storageFor(producer.x, lib)?.find((e) => e.condition === condition);
    if (!entry) continue;
    const limit = limitOfEntry(entry);
    const kept = { max: limit.max, ...(limit.imputed ? { imputed: true } : {}) };
    const step = (which: "enter" | "exit"): Op | undefined => {
      const written = entry[which];
      if (!written) return undefined;
      const time = written.time;
      const d = typeof time?.duration === "string" ? span(time.duration) : undefined;
      const attention = !time ? "active" : typeof time.attention === "string" ? time.attention : time.attention.class;
      const node = `${path}:${which}`;
      const op: Op = {
        x: {
          ...producer.x,
          path: node,
          node: { kind: "op", id: which, technique: written.technique, text: written.text },
          inputs: [],
          after: [],
        },
        dur: d?.min ?? 0,
        range: d ? { min: d.min, max: d.max } : { min: 0, max: undefined },
        load: attention === "active" ? 100 : 0,
        poll: undefined,
        needs: [],
        heat: [],
        safe: attention === "passive",
        enters: [],
        preds: [],
        succs: [],
        control: [],
      };
      out.set(node, op);
      return op;
    };
    const join = (from: Op, to: Op, edge: Omit<Edge, "op">) => {
      from.succs.push({ ...edge, op: to.x.path });
      to.preds.push({ ...edge, op: from.x.path });
    };
    // Cleanings stay after the producer; every consumer draws the output from where it was put.
    const consumers = producer.succs.filter((e) => !out.get(e.op)?.cleaning);
    for (const edge of consumers) {
      producer.succs.splice(producer.succs.indexOf(edge), 1);
      const { preds } = must(out, edge.op);
      for (let i = preds.length - 1; i >= 0; i--) if (preds[i]?.op === path) preds.splice(i, 1);
    }
    const { deadline } = producer;
    delete producer.deadline;
    const enter = step("enter");
    if (enter) join(producer, enter, { max: 0 });
    const source = enter ?? producer;
    const exit = step("exit");
    if (exit) join(source, exit, kept);
    for (const edge of consumers) {
      const consumer = must(out, edge.op);
      const { op: _op, max: _max, imputed: _imputed, ...rest } = edge;
      if (exit && edge.op === before) join(exit, consumer, { ...rest, max: 0 });
      else join(source, consumer, { ...rest, ...kept });
    }
    if (!deadline) continue;
    if (exit && before === undefined) exit.deadline = { at: deadline.at, max: 0, imputed: false };
    else source.deadline = { at: deadline.at, ...limit };
  }
  return out;
}

/** The ops of a timeline: those of `ops`, with the storage steps it holds. */
function heldStorageSteps(ops: Map<string, Op>, timeline: Timeline, lib: Library): Map<string, Op> {
  const at = new Map(timeline.tasks.map((t) => [t.node, t]));
  const plan = new Map(
    timeline.tasks.flatMap((t): [string, Storing][] => {
      const op = ops.get(t.node);
      const exit = at.get(`${t.node}:exit`);
      if (t.stored === undefined || !op || !(exit || at.has(`${t.node}:enter`))) return [];
      const before = op.succs.find((e) => exit && at.get(e.op)?.start === exit.end)?.op;
      return [[t.node, { condition: t.stored, ...(before !== undefined ? { before } : {}) }]];
    }),
  );
  return plan.size ? withStorageSteps(ops, plan, lib) : ops;
}

/** The ops with the outputs of `paths` allowed to wait as long as their longest listed condition keeps them. */
function keptAhead(ops: ReadonlyMap<string, Op>, paths: ReadonlySet<string>): Map<string, Op> {
  const limitFor = (p: string) => (paths.has(p) ? ops.get(p)?.ahead : undefined);
  const relimit = (edge: Edge, limit: Limit | undefined): Edge => {
    if (!limit) return edge;
    const { imputed: _, ...rest } = edge;
    return { ...rest, max: limit.max, ...(limit.imputed ? { imputed: true } : {}) };
  };
  return new Map(
    [...ops].map(([path, op]): [string, Op] => {
      const mine = limitFor(path);
      return [
        path,
        {
          ...op,
          preds: op.preds.map((e) => relimit(e, limitFor(e.op))),
          succs: op.succs.map((e) => relimit(e, mine)),
          ...(mine
            ? { stored: true as const, ...(op.deadline ? { deadline: { ...mine, at: op.deadline.at } } : {}) }
            : {}),
        },
      ];
    }),
  );
}

/**
 * The ops with every step that feeds a stored output inside its own sub-recipe tied to it by no-wait edges, so the
 * sub-recipe is placed as one block (early, in a window that holds it) rather than split at an unstored edge (#388).
 */
function wholeAhead(ops: ReadonlyMap<string, Op>, paths: ReadonlySet<string>): Map<string, Op> {
  const tied = new Set<string>();
  for (const root of paths) {
    const prefix = root.slice(0, root.lastIndexOf("/") + 1);
    const queue = [root];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const op = must(ops, next);
      for (const e of op.preds)
        if (e.op.startsWith(prefix) && !paths.has(e.op) && !tied.has(`${e.op}→${op.x.path}`)) {
          tied.add(`${e.op}→${op.x.path}`);
          queue.push(e.op);
        }
    }
  }
  const tie = (from: string, edge: Edge, to: string): Edge => (tied.has(`${from}→${to}`) ? { ...edge, max: 0 } : edge);
  return new Map(
    [...ops].map(([path, op]): [string, Op] => [
      path,
      {
        ...op,
        preds: op.preds.map((e) => tie(e.op, e, path)),
        succs: op.succs.map((e) => tie(path, e, e.op)),
      },
    ]),
  );
}

/** Each task's additions, in time order, from the placed slices. */
function additionsByTask(placed: readonly Placed[]): Map<string, Addition[]> {
  const out = new Map<string, Addition[]>();
  for (const p of [...placed].sort((a, b) => a.start - b.start || cmpStr(a.path, b.path))) {
    if (!p.addition) continue;
    const { to, from, at, cost } = p.addition;
    out.set(to, [...(out.get(to) ?? []), { from, at, cost }]);
  }
  return out;
}

/** The op's imputed storage limit, where its output waits at least half of it (for a consumer, or for serving): where the guess matters. */
function imputedKeep(op: Op, ops: Map<string, Op>, placed: readonly Placed[]): number | undefined {
  const { end, waitFor } = waitsOf(op, ops, placed);
  const matters = (wait: number, max: number) => wait > 0 && wait >= max / 2;
  const keeps = [
    ...op.succs.filter((s) => s.imputed && matters(waitFor(s), s.max!)).map((s) => s.max!),
    ...(op.deadline?.imputed && matters(op.deadline.at - end, op.deadline.max!) ? [op.deadline.max!] : []),
  ];
  return keeps.length ? Math.min(...keeps) : undefined;
}

/** When the op ends, and how long its output waits for each consumer. */
function waitsOf(op: Op, ops: Map<string, Op>, placed: readonly Placed[]) {
  const at = new Map(placed.map((p) => [p.path, p]));
  const end = must(at, op.x.path).end;
  const waitFor = (s: Edge) => {
    const c = must(at, s.op);
    return c.start + lagOf(s, must(ops, s.op), c.end - c.start).last - end;
  };
  return { end, waitFor };
}

/**
 * The listed condition the op's output waits in: the one with the shortest limit that covers its longest wait,
 * and whose written `enter` and `exit` steps fit inside it (`withStorageSteps` places them).
 * Unset while it still keeps as made, and for storage with an as-made entry that no timeline had to pass.
 */
function storedIn(
  op: Op,
  ops: Map<string, Op>,
  placed: readonly Placed[],
  lib: Library,
  issues: string[] = [],
): string | undefined {
  const storage = storageFor(op.x, lib);
  const asMade = storage?.find((s) => !s.condition);
  if (!storage || (asMade && !op.stored)) return undefined;
  const { end, waitFor } = waitsOf(op, ops, placed);
  const wait = Math.max(0, ...op.succs.map(waitFor), ...(op.deadline ? [op.deadline.at - end] : []));
  if (wait <= (asMade ? limitOfEntry(asMade).max : IMPUTED(undefined))) return undefined;
  const fits = storage
    .flatMap((s) =>
      s.condition ? [{ condition: s.condition, max: limitOfEntry(s).max, steps: stepsTime(s), exit: !!s.exit }] : [],
    )
    .filter((s) => s.max >= wait && s.steps <= wait)
    .sort((a, b) => a.max - b.max || cmpStr(a.condition, b.condition));
  // A consumer that needs a state is reached by a condition's `exit` step: waiting past as made, only those bridge it.
  const needs = op.succs.filter((s) => s.requires);
  const bridging = needs.length ? fits.filter((s) => s.exit) : fits;
  if (fits.length && !bridging.length)
    issues.push(
      ...needs.map(
        (s) =>
          `${op.x.path}: ${s.op} needs it at ${(s.requires ?? []).join(", ")}, but no condition it can wait in has an exit step to reach it`,
      ),
    );
  return (bridging[0] ?? fits[0])?.condition;
}

/** A required state as "key value" pairs, for messages ("temp 65-70 [degF]"). */
const statesOf = (state: Readonly<Record<string, string | readonly string[]>>): string[] =>
  Object.entries(state).map(([k, v]) => `${k} ${typeof v === "string" ? v : v.join(" or ")}`);

/**
 * The fallback where the storage steps couldn't be placed (see `withStorageSteps()`): inferred tasks for each stored
 * output's written `enter` step (right after its producer) and `exit` step (ending when the first consumer starts,
 * or at serving), each at its least duration. They aren't counted in the goals, nor placed against the cook's other
 * work; a step outside the availability windows is reported as an issue, an intermittent one counting as needing the
 * cook.
 */
function storageSteps(
  tasks: readonly Task[],
  ops: Map<string, Op>,
  placed: readonly Placed[],
  lib: Library,
  windows: readonly Window[],
  issues: string[],
): Task[] {
  const at = new Map(placed.map((p) => [p.path, p]));
  return tasks.flatMap((t): Task[] => {
    const op = ops.get(t.node);
    const entry =
      t.stored === undefined || !op ? undefined : storageFor(op.x, lib)?.find((s) => s.condition === t.stored);
    if (!op || !entry) return [];
    const ends = [...op.succs.map((s) => at.get(s.op)?.start), ...(op.deadline ? [op.deadline.at] : [])].filter(
      (n): n is number => n !== undefined,
    );
    const consumer = Math.min(...ends);
    const step = (which: "enter" | "exit", from: number, dir: 1 | -1): Task[] => {
      const written = entry[which];
      if (!written) return [];
      const time = written.time;
      const d = typeof time?.duration === "string" ? span(time.duration) : undefined;
      const dur = d?.min ?? 0;
      const attention = !time ? "active" : typeof time.attention === "string" ? time.attention : time.attention.class;
      const [start, end] = dir === 1 ? [from, from + dur] : [from - dur, from];
      const node = `${t.node}:${which}`;
      // Not placed against the cook's other work yet, but an issue is reported where a step falls outside the windows.
      issues.push(
        ...windowProblem(
          windows,
          { node, load: attention === "passive" ? 0 : 100, safe: attention === "passive" },
          { start, end },
        ),
      );
      return [
        {
          node,
          start,
          end,
          load: attention === "active" ? 100 : 0,
          resources: attention === "active" ? ["cook"] : [],
          range: d ? rangeOf({ min: d.min, max: d.max }) : { min: 0 },
          inferred: true,
        },
      ];
    };
    return [...step("enter", t.end, 1), ...(Number.isFinite(consumer) ? step("exit", consumer, -1) : [])];
  });
}

/** The least time an entry's written `enter` and `exit` steps take together; a step with no plain duration takes none. */
const stepsTime = (s: StorageEntry): number =>
  [s.enter, s.exit].reduce(
    (sum, step) => sum + (typeof step?.time?.duration === "string" ? (span(step.time.duration)?.min ?? 0) : 0),
    0,
  );

const rangeOf = (r: { readonly min: number; readonly max: number | undefined }): Task["range"] =>
  r.max === undefined ? { min: r.min } : { min: r.min, max: r.max };

/** A stateful item's lane name: the type, numbered when the kitchen has several ("oven 2"). */
const resourceOf = (h: { readonly lane: string; readonly item: number }, stateful: StatefulLanes) =>
  (stateful.get(h.lane)?.items.length ?? 1) > 1 ? `${h.lane} ${h.item + 1}` : h.lane;

/** Which item of `lane` a task's resources name (the first, if none). */
function itemOf(lane: string, resources: readonly string[]): number {
  for (const r of resources) {
    if (r === lane) return 0;
    const n = r.startsWith(`${lane} `) ? Number(r.slice(lane.length + 1)) : NaN;
    if (Number.isInteger(n) && n >= 1) return n - 1;
  }
  return 0;
}

/**
 * Tolerance-lexicographic comparison in the mode's order: negative if `a` is better.
 * @experimental
 */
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

/** What `buildOps()` builds: the ops, and the paths of the steps it can't time and of those it treats as hands-off. */
interface BuiltOps {
  readonly ops: Map<string, Op>;
  readonly pools: Pools;
  readonly untimed: readonly string[];
  readonly intermittent: readonly string[];
}

/** The timeline's summary issues for a `buildOps()` result, in the order it has always reported them. */
function summaryIssues({ untimed, intermittent }: BuiltOps): string[] {
  return [
    ...(intermittent.length
      ? [
          `${intermittent.length} intermittent step(s) are treated as hands-off without a Technique lexicon: ${intermittent.join(", ")}`,
        ]
      : []),
    ...(untimed.length ? [`${untimed.length} step(s) have no duration and take no time: ${untimed.join(", ")}`] : []),
  ];
}

/**
 * An intermittent op's polls and its share of the cook: the time per check over the check interval, from the step
 * or its Technique in the lexicon. A step that takes no time polls not at all; when neither says, the op takes the
 * whole cook and the timeline says so.
 */
function pollingOf(
  x: XNode,
  dur: number,
  lexicon: PollingLexicon,
  issues: string[],
): { readonly load: number; readonly poll?: Poll } {
  const node = x.node;
  if (node.kind !== "op" || dur <= 0) return { load: 0 };
  const attention = node.time?.attention;
  const said = typeof attention === "object" ? attention : undefined;
  const fallback = lexicon.techniques.get(node.technique)?.polling;
  const count = said?.polls === undefined ? undefined : countOf(said.polls);
  const cost =
    said?.poll_cost !== undefined
      ? seconds(said.poll_cost)
      : fallback === undefined
        ? undefined
        : seconds(fallback.cost);
  const every =
    said?.poll_every !== undefined
      ? seconds(said.poll_every)
      : count !== undefined
        ? dur / count
        : fallback === undefined
          ? undefined
          : seconds(fallback.every);
  if (cost === undefined || every === undefined || every <= 0) {
    issues.push(`${x.path}: no polling defaults for ${node.technique}; taking all of the cook`);
    return { load: 100 };
  }
  return {
    load: Math.min(100, Math.ceil((100 * cost) / every)),
    poll: { cost, count: count ?? Math.max(1, Math.floor(dur / every)) },
  };
}

/** A count's middle, rounded, and at least 1 ("2-3" is 3). */
function countOf(text: string): number {
  const [term] = parseQuantity(text).terms;
  const base = term === undefined ? undefined : termToBase(term);
  if (base === undefined) return 1;
  const hi = base.hi === undefined ? base.lo : base.hi;
  return Math.max(1, Math.round((num(base.lo) + num(hi)) / 2));
}

/**
 * When each task with polls is checked, in seconds relative to serving: spread evenly inside the task, then moved
 * later while a check would overlap one already taken, so two never collide (unless that would run past its task).
 */
function pollTimes(placed: readonly Placed[], ops: Map<string, Op>): Map<string, readonly number[]> {
  const checks = placed
    .flatMap((p) => {
      const poll = ops.get(p.path)?.poll;
      if (poll === undefined) return [];
      return Array.from({ length: poll.count }, (_, i) => ({
        path: p.path,
        at: p.start + Math.round(((i + 1) * (p.end - p.start)) / (poll.count + 1)),
        cost: poll.cost,
        end: p.end,
      }));
    })
    .sort((a, b) => a.at - b.at || cmpStr(a.path, b.path));
  const taken: { readonly start: number; readonly end: number }[] = placed
    .filter((p) => p.addition)
    .map((p) => ({ start: p.start, end: p.end }));
  const times = new Map<string, number[]>();
  for (const c of checks) {
    let at = c.at;
    let hit = taken.find((t) => t.start < at + c.cost && at < t.end);
    while (hit !== undefined) {
      at = hit.end;
      hit = taken.find((t) => t.start < at + c.cost && at < t.end);
    }
    if (at + c.cost > c.end) at = c.at;
    taken.push({ start: at, end: at + c.cost });
    times.set(c.path, [...(times.get(c.path) ?? []), at]);
  }
  return times;
}

function buildOps(
  exp: Expansion,
  lib: Library,
  opts: ScheduleOptions,
  stateful: StatefulLanes,
  issues: string[],
): BuiltOps {
  const byPath = new Map(exp.nodes.map((n) => [n.path, n]));
  const ops = new Map<string, Op>();
  const pools = poolsOf(opts.equipment);
  const intermittent: string[] = [];
  const untimed: string[] = [];
  const raw = new Map<string, RawHeat[]>();
  const perItems = new Map<string, PerItem>();
  for (const x of exp.nodes) {
    if (x.node.kind !== "op") continue;
    const t = x.node.time;
    const known = !t ? opts.lexicon?.techniques.get(x.node.technique)?.attention : undefined;
    const cls = !t ? (known ?? "active") : typeof t.attention === "string" ? t.attention : t.attention.class;
    if (cls === "intermittent" && !opts.lexicon) intermittent.push(x.path);
    const { needs, heat } = opts.equipment
      ? needsOf(x, lib, opts.equipment, pools, stateful, issues)
      : { needs: [], heat: [] };
    const station = opts.stations ? stationFor(x, lib, opts.stations) : undefined;
    const tethered = opts.stations?.tetheredTechniques.includes(x.node.technique) ? (true as const) : undefined;
    let r = t?.duration === undefined ? undefined : remainingDuration(x, t.duration, byPath, issues);
    // A preheat with no time takes its equipment type's.
    const lane = heat.find((h) => h.exclusive)?.lane;
    if (!r && lane) r = stateful.get(lane)!.preheat;
    if (!r) untimed.push(x.path);
    const dur = r?.typ ?? 0;
    // An intermittent step's share comes from its polling, which only a lexicon can supply.
    const polling = cls === "intermittent" && opts.lexicon ? pollingOf(x, dur, opts.lexicon, issues) : undefined;
    // A step that takes no time can't hold an oven at a temperature.
    if (dur > 0 && heat.length) raw.set(x.path, heat);
    const load = cls === "active" ? 100 : (polling?.load ?? 0);
    const per =
      r !== undefined && t?.duration !== undefined ? perItemShape(x, t.duration, r.typ, load, byPath) : undefined;
    if (per) perItems.set(x.path, per);
    const rawFood =
      opts.stations !== undefined && washTime(opts.stations) > 0 && load > 0 && takesRaw(x, byPath, lib, opts.stations);
    ops.set(x.path, {
      x,
      dur,
      range: { min: r?.min ?? 0, max: r ? r.max : 0 },
      load,
      poll: polling?.poll,
      ...(known !== undefined ? { defaulted: true as const } : {}),
      needs,
      heat: [],
      safe: leaveSafe(x, needs, heat, opts),
      enters: x.inputs.flatMap((e) => (e.interject ? [{ from: nodeOfRef(e.from), interject: e.interject }] : [])),
      preds: [],
      succs: [],
      control: [],
      station,
      tethered,
      ...(rawFood ? { raw: true as const } : {}),
    });
  }
  // Control edges name ops (the graph checks it), wherever in the expansion they land.
  for (const op of ops.values()) {
    op.control = (op.x.control ?? []).flatMap((edge): Control[] => {
      const at = edge.type === "start-when" ? edge.from : edge.with;
      if (!ops.has(at)) return [];
      return edge.type === "start-when"
        ? [{ kind: edge.type, op: at, offset: edge.offset === undefined ? 0 : seconds(edge.offset) }]
        : [{ kind: edge.type, op: at, offset: 0 }];
    });
  }
  // Op predecessors through non-op nodes (shared-batch portions, pass-throughs).
  const opPreds = nearestOps(exp);
  // A preheat makes no food, so nothing limits how long its heat waits.
  const limit = (p: string): Limit => {
    const op = ops.get(p)!;
    return op.x.node.kind === "op" && op.x.node.technique === "preheat"
      ? { max: undefined, imputed: false }
      : limitOf(storageFor(op.x, lib));
  };
  for (const op of ops.values()) {
    const technique = op.x.node.kind === "op" ? op.x.node.technique : undefined;
    const ahead = technique === "preheat" ? undefined : aheadOf(storageFor(op.x, lib));
    if (ahead) op.ahead = ahead;
  }
  for (const op of ops.values()) {
    issues.push(...additionIssues(op.x.path, op.dur, op.enters));
    for (const p of new Set(sourcesOf(op.x).flatMap((f) => opPreds(f)))) {
      if (p === op.x.path) continue;
      const l = limit(p);
      // The food is needed only when it enters if every way the step draws on this producer interjects.
      const drawn = op.x.inputs.filter((e) => opPreds(nodeOfRef(e.from)).includes(p));
      const enters =
        drawn.length && drawn.every(interjects) && !op.x.after.some((a) => opPreds(a).includes(p))
          ? drawn.filter(interjects).map((e) => ({ from: nodeOfRef(e.from), interject: e.interject }))
          : undefined;
      const requires = [...new Set(drawn.flatMap((e) => (e.requires ? statesOf(e.requires) : [])))].sort(cmpStr);
      const edge = (to: string): Edge => ({
        op: to,
        max: l.max,
        ...(l.imputed ? { imputed: true } : {}),
        ...(enters ? { enters } : {}),
        ...(requires.length ? { requires } : {}),
      });
      op.preds.push(edge(p));
      ops.get(p)!.succs.push(edge(op.x.path));
    }
  }
  bridgeHeat(ops, raw, stateful, limit);
  for (const port of Object.keys(opts.serveBy ?? {}).sort(cmpStr))
    if (!Object.prototype.hasOwnProperty.call(exp.outputs, port)) issues.push(`serve-by: no output "${port}"`);
  const outputTimes = new Map<string, number>();
  for (const [port, out] of Object.entries(exp.outputs)) {
    const asked = opts.serveBy?.[port];
    let at = 0;
    if (asked !== undefined) {
      if (asked > 0) issues.push(`serve-by: "${port}" is after the deadline`);
      else at = asked;
    }
    for (const p of opPreds(nodeOfRef(out))) {
      const previous = outputTimes.get(p);
      if (previous === undefined || at < previous) outputTimes.set(p, at);
    }
  }
  for (const [p, at] of outputTimes) ops.get(p)!.deadline = { ...limit(p), at };
  applyPipelines(ops, perItems, outputTimes, pools, opPreds);
  return { ops, pools, untimed, intermittent };
}

/**
 * Ties each recipe's own preheats to its steps on the same equipment ("the oven state comes from the
 * preheat's effects"). Within one sub-recipe instance: a step that names no state takes the one its
 * preheats set, if they agree (else "on"); a preheat to a state comes before the steps that need it,
 * unless they come before it; and a run starting with such a step keeps room for that preheat.
 */
function bridgeHeat(
  ops: Map<string, Op>,
  raw: ReadonlyMap<string, readonly RawHeat[]>,
  stateful: StatefulLanes,
  limit: (p: string) => Limit,
) {
  const instance = (o: Op) => `${o.x.impl} ${o.x.path.slice(0, o.x.path.lastIndexOf("/") + 1)}`;
  const preheats = [...raw].filter(([, hs]) => hs.some((h) => h.exclusive)).map(([p]) => ops.get(p)!);
  const setsTo = (o: Op, lane: string) =>
    (raw.get(o.x.path) ?? []).filter((h) => h.exclusive && h.lane === lane).map((h) => h.state!);
  const reaches = (from: string, to: string) => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const p = stack.pop()!;
      if (p === to) return true;
      if (!seen.has(p)) {
        seen.add(p);
        stack.push(...ops.get(p)!.succs.map((s) => s.op));
      }
    }
    return false;
  };
  for (const [path, hs] of raw) {
    const op = ops.get(path)!;
    const mine = preheats.filter((t) => t !== op && instance(t) === instance(op));
    op.heat = hs.map((h) => {
      const named = new Set(mine.flatMap((t) => setsTo(t, h.lane)));
      const state = h.state ?? (named.size === 1 ? [...named][0]! : "on");
      let lead = stateful.get(h.lane)!.preheat.typ;
      if (!h.sets) {
        for (const t of mine.filter((t) => setsTo(t, h.lane).includes(state))) {
          if (!op.preds.some((e) => e.op === t.x.path) && !reaches(path, t.x.path)) {
            const { max, imputed } = limit(t.x.path);
            op.preds.push({ op: t.x.path, max, ...(imputed ? { imputed } : {}) });
            t.succs.push({ op: path, max, ...(imputed ? { imputed } : {}) });
          }
          if (op.preds.some((e) => e.op === t.x.path)) lead = Math.max(lead, t.dur);
        }
      }
      return { ...h, state, lead };
    });
  }
}

/**
 * The inferred cleaning steps (#348, Proposed in domain-model "Equipment state > Cleaning"): ops the scheduler adds
 * before placement, so the cook's load and the equipment account for them. When a recipe slot of a type with a `clean`
 * time needs an item that an earlier slot used (every never-used item is taken), a `clean@<type>` op sits between
 * the two slots, unless the later one draws residue from the earlier. Off without a kitchen.
 */
function addCleanings(base: ReadonlyMap<string, Op>, opts: ScheduleOptions, stateful: StatefulLanes): Map<string, Op> {
  const ops = new Map([...base].map(([p, o]): [string, Op] => [p, { ...o, preds: [...o.preds], succs: [...o.succs] }]));
  const equipment = opts.equipment;
  if (!equipment) return ops;
  const rank = new Map<string, number>();
  const rankOf = (p: string): number => {
    const known = rank.get(p);
    if (known !== undefined) return known;
    rank.set(p, 0);
    const r = 1 + Math.max(-1, ...must(ops, p).preds.map((e) => rankOf(e.op)));
    rank.set(p, r);
    return r;
  };
  // Ops tied by a control edge start or end together: ordering them apart could make a cycle.
  const tied = new Map<string, string[]>();
  for (const [p, op] of ops)
    for (const c of op.control) {
      tied.set(p, [...(tied.get(p) ?? []), c.op]);
      tied.set(c.op, [...(tied.get(c.op) ?? []), p]);
    }
  // Ops joined by no-wait edges stay together, so a cleaning can't come between them.
  const together = new Map<string, number>();
  for (const p of ops.keys()) {
    if (together.has(p)) continue;
    const stack = [p];
    together.set(p, together.size);
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const o = must(ops, next);
      for (const e of [...o.succs, ...o.preds])
        if (e.max === 0 && !together.has(e.op)) {
          together.set(e.op, must(together, p));
          stack.push(e.op);
        }
    }
  }
  const members = new Map<number, string[]>();
  for (const [p, id] of together) members.set(id, [...(members.get(id) ?? []), p]);
  const joined = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
    const ids = new Set([...a].map((p) => together.get(p)));
    return [...b].some((p) => ids.has(together.get(p)));
  };
  const reaches = (from: ReadonlySet<string>, to: ReadonlySet<string>) => {
    const seen = new Set<string>();
    const stack = [...from];
    for (let p = stack.pop(); p !== undefined; p = stack.pop()) {
      if (to.has(p)) return true;
      if (!seen.has(p)) {
        seen.add(p);
        stack.push(
          ...must(ops, p).succs.map((e) => e.op),
          ...(tied.get(p) ?? []),
          ...(members.get(together.get(p) ?? -1) ?? []),
        );
      }
    }
    return false;
  };
  const lanes = [...new Set(equipment.kitchen.items.map((i) => i.type))].sort(cmpStr);
  for (const lane of lanes) {
    const type = equipment.registry.types.get(lane);
    const time = type === undefined || type.consumable || type.clean === undefined ? undefined : span(type.clean);
    if (time === undefined || stateful.has(lane)) continue;
    const total = equipment.kitchen.items.reduce((n, i) => (i.type === lane ? n + i.count : n), 0);
    const slots = new Map<string, { units: number; paths: Set<string>; at: number }>();
    for (const [path, op] of [...ops]) {
      for (const w of op.needs) {
        if (w.lanes[0] !== lane) continue;
        const s = slots.get(w.slot) ?? { units: w.units, paths: new Set<string>(), at: Infinity };
        s.paths.add(path);
        s.at = Math.min(s.at, rankOf(path));
        slots.set(w.slot, s);
      }
    }
    const order = [...slots].sort(([a, x], [b, y]) => x.at - y.at || cmpStr(a, b));
    let fresh = total;
    const used: { paths: ReadonlySet<string>; units: number }[] = [];
    let n = 0;
    for (const [, s] of order) {
      let need = s.units;
      const take = Math.min(need, fresh);
      fresh -= take;
      need -= take;
      const dirty: ReadonlySet<string>[] = [];
      for (const u of used) {
        if (need <= 0) break;
        if (u.units <= 0) continue;
        const got = Math.min(need, u.units);
        u.units -= got;
        need -= got;
        const drawsResidue = [...s.paths].some((p) =>
          must(ops, p).x.inputs.some((e) => residueOf(ops, e.from) && u.paths.has(nodeOfRef(e.from))),
        );
        // Only where the recipe already puts the earlier slot first: choosing an order for two independent slots would
        // fix one the placer should find (the oven's states, the fixtures' windows).
        if (!drawsResidue && !joined(s.paths, u.paths) && reaches(u.paths, s.paths) && !reaches(s.paths, u.paths))
          dirty.push(u.paths);
      }
      used.push({ paths: s.paths, units: s.units });
      if (!dirty.length) continue;
      const before = new Set(dirty.flatMap((d) => [...d]));
      const path = `clean@${lane}${++n > 1 ? `#${n}` : ""}`;
      const node: OpNode = { id: `clean-${lane}`, kind: "op", technique: "clean", text: `Wash the ${lane}.` };
      const x: XNode = { path, impl: "", node, factor: ONE, state: {}, inputs: [], after: [] };
      const first = [...s.paths].filter((p) => !must(ops, p).preds.some((e) => s.paths.has(e.op)));
      const last = [...before].filter((p) => !must(ops, p).succs.some((e) => before.has(e.op)));
      const clean: Op = {
        x,
        dur: time.typ,
        range: { min: time.min, max: time.max },
        load: 100,
        poll: undefined,
        needs: [{ slot: path, lanes: [lane], units: 1 }],
        heat: [],
        safe: false,
        enters: [],
        preds: last.map((p) => ({ op: p, max: undefined })),
        succs: first.map((p) => ({ op: p, max: undefined })),
        control: [],
        cleaning: true,
      };
      ops.set(path, clean);
      for (const p of last) must(ops, p).succs.push({ op: path, max: undefined });
      for (const p of first) must(ops, p).preds.push({ op: path, max: undefined });
    }
  }
  return ops;
}

/** Whether an input ref names an output port that leaves its residue in a vessel ("pour_off.residue"). */
function residueOf(ops: ReadonlyMap<string, Op>, ref: string): boolean {
  const node = ops.get(nodeOfRef(ref))?.x.node;
  const port = ref.slice(ref.indexOf(".") + 1);
  const out = node?.kind === "op" && ref.includes(".") ? node.out?.[port] : undefined;
  return typeof out === "object" && "vessel" in out;
}

/**
 * A step's duration, less the time already spent reaching `x.reached` (domain model › Shared batches): a split batch's
 * continuing step counts only the higher state's time minus the lower's, for its own amount, never below zero.
 */
function remainingDuration(x: XNode, d: string | Record<string, string>, byPath: Map<string, XNode>, issues: string[]) {
  const whole = durationOf(x, d, byPath, issues);
  const by = typeof d === "string" ? undefined : d["by"];
  const prior = by === undefined ? undefined : x.reached?.[by];
  // A table with no row for the lower state says nothing about the time already spent.
  if (!whole || typeof d === "string" || by === undefined || prior === undefined || d[prior] === undefined)
    return whole;
  const done = durationOf({ ...x, state: { ...x.state, [by]: prior } }, d, byPath, issues);
  if (!done) return whole;
  const typ = Math.max(0, whole.typ - done.typ);
  return {
    min: Math.min(typ, Math.max(0, whole.min - done.min)),
    typ,
    max: whole.max === undefined || done.max === undefined ? undefined : Math.max(typ, whole.max - done.max),
  };
}

/** Seconds: typical (the middle of a range), min, and max (undefined when open-ended). */
function durationOf(x: XNode, d: string | Record<string, string>, byPath: Map<string, XNode>, issues: string[]) {
  if (typeof d === "string") return span(d);
  const by = d["by"];
  let text = d["batch"];
  if (by !== undefined) {
    const keys = Object.keys(d).filter((k) => k !== "by" && k !== "per" && k !== "batch" && k !== "overhead");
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
  // Batched ("per" capacity with a "batch" time): whole batches, each with any "overhead" (unloading, reheating
  // the pan). Linear ("per" amount): proportional. Pipelining is applied after the ops are built.
  const batched = d["batch"] !== undefined;
  const k = batched ? Math.max(1, Math.ceil(amount - 1e-9)) : amount;
  const extra = (batched && d["overhead"] !== undefined && span(d["overhead"])) || { min: 0, typ: 0, max: 0 };
  return {
    min: Math.round((base.min + extra.min) * k),
    typ: Math.round((base.typ + extra.typ) * k),
    max: base.max === undefined || extra.max === undefined ? undefined : Math.round((base.max + extra.max) * k),
  };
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

/** The middle of a single-term quantity, in its measure's base unit. */
function mid(q: Quantity | "remainder" | undefined): { readonly key: string; readonly v: number } | undefined {
  const [term, ...rest] = q === undefined || q === "remainder" ? [] : q.terms;
  const b = term && !rest.length ? termToBase(term) : undefined;
  return b && { key: b.key, v: (num(b.lo) + num(b.hi ?? b.lo)) / 2 };
}

/**
 * How much an input draws, measured in `key`: its own amount, else its source's; else the declared yield
 * of the port it draws, or of the port that an earlier step's first input draws ("sear the salted cubes"
 * measures the trimmed cubes). Raw amounts further back don't count: they may be the pan's oil.
 */
function drawnAmount(e: XNode["inputs"][number], key: string, byPath: Map<string, XNode>): number | undefined {
  const source = byPath.get(nodeOfRef(e.from));
  const own = mid(e.qty !== undefined && e.qty !== "remainder" ? e.qty : source?.qty);
  if (own?.key === key) return own.v;
  // An edge's own amount in another measure is a share nobody can convert here.
  return e.qty === undefined || e.qty === "remainder" ? yieldOf(e.from, key, byPath) : undefined;
}

/** The declared yield behind a reference to a step, in `key`, scaled as the step is. */
function yieldOf(ref: string, key: string, byPath: Map<string, XNode>): number | undefined {
  const step = byPath.get(nodeOfRef(ref));
  if (step?.node.kind !== "op") return undefined;
  const port = ref.slice(step.path.length + 1);
  if (port) {
    const declared = step.node.out?.[port]?.["qty"];
    const m = typeof declared === "string" && isCanonicalQuantity(declared) ? mid(parseQuantity(declared)) : undefined;
    return m?.key === key ? m.v * num(step.factor) : undefined;
  }
  const [main] = step.inputs;
  return main && (main.qty === undefined || main.qty === "remainder") ? yieldOf(main.from, key, byPath) : undefined;
}

/** How many `per` the op's first comparable input amounts to (middles of ranges). */
function amountIn(x: XNode, per: Quantity, byPath: Map<string, XNode>): number | undefined {
  const unit = mid(per);
  if (!unit || unit.v === 0) return undefined;
  for (const e of x.inputs) {
    const v = drawnAmount(e, unit.key, byPath);
    if (v !== undefined) return v / unit.v;
  }
  return undefined;
}

/** A per-item step's timing: its count, food time per item, and hands time per item. */
interface PerItem {
  readonly n: number;
  readonly food: number;
  readonly hands: number;
}

/**
 * A step's per-item timing when its duration is a batched one whose `per` is one named unit, with no overhead;
 * `total` is its whole duration and `load` its attention share.
 */
function perItemShape(
  x: XNode,
  duration: string | Readonly<Record<string, string>>,
  total: number,
  load: number,
  byPath: Map<string, XNode>,
): PerItem | undefined {
  if (typeof duration === "string") return undefined;
  const perText = duration["per"];
  if (perText === undefined || duration["batch"] === undefined || duration["overhead"] !== undefined) return undefined;
  const per = parseQuantity(perText);
  const [term, extra] = per.terms;
  if (
    term === undefined ||
    extra !== undefined ||
    term.approx ||
    term.bound !== undefined ||
    term.hi !== undefined ||
    term.unit === undefined ||
    !isNamedUnit(term.unit) ||
    !eq(term.lo, ONE)
  )
    return undefined;
  const amount = amountIn(x, per, byPath);
  if (amount === undefined) return undefined;
  const n = Math.ceil(amount - 1e-9);
  if (n < 2) return undefined;
  const food = total / n;
  return { n, food, hands: Math.round((food * load) / 100) };
}

/**
 * Overlaps each eligible pair of per-item steps, A feeding B: their durations, loads, ranges and the edge's lag
 * take the pipeline's cycle. Mutates the ops in place.
 */
function applyPipelines(
  ops: Map<string, Op>,
  perItems: ReadonlyMap<string, PerItem>,
  outputTimes: ReadonlyMap<string, number>,
  pools: Pools,
  opPreds: (path: string) => readonly string[],
): void {
  const dataSources = new Map<string, Set<string>>();
  for (const op of ops.values())
    dataSources.set(op.x.path, new Set(op.x.inputs.flatMap((e) => opPreds(nodeOfRef(e.from)))));
  const dataSuccs = new Map<string, Set<string>>();
  for (const [path, sources] of dataSources)
    for (const source of sources) {
      const set = dataSuccs.get(source) ?? new Set<string>();
      set.add(path);
      dataSuccs.set(source, set);
    }
  const controlled = new Set<string>();
  for (const op of ops.values())
    for (const edge of op.control) {
      controlled.add(op.x.path);
      controlled.add(edge.op);
    }
  for (const aPath of [...ops.keys()].sort(cmpStr)) {
    const a = must(ops, aPath);
    const pa = perItems.get(aPath);
    if (!pa || controlled.has(aPath) || a.tethered === true || a.enters.length) continue;
    if (outputTimes.has(aPath) || a.succs.length !== 1) continue;
    const succ = a.succs[0];
    if (succ === undefined) continue;
    const bPath = succ.op;
    const b = ops.get(bPath);
    const pb = perItems.get(bPath);
    if (!b || !pb || pb.n !== pa.n) continue;
    if (controlled.has(bPath) || b.tethered === true || b.enters.length) continue;
    const sources = dataSources.get(bPath);
    if (!sources || sources.size !== 1 || !sources.has(aPath)) continue;
    const before = dataSources.get(aPath);
    const after = dataSuccs.get(bPath);
    if ([...(before ?? [])].some((p) => perItems.has(p)) || [...(after ?? [])].some((p) => perItems.has(p))) continue;
    let cycle = Math.max(pa.food, pb.food, pa.hands + pb.hands);
    if (cycle <= 0) continue;
    const loads = () => [Math.ceil((100 * pa.hands) / cycle), Math.ceil((100 * pb.hands) / cycle)] as const;
    let [loadA, loadB] = loads();
    while (loadA + loadB > 100) {
      cycle += 1;
      [loadA, loadB] = loads();
    }
    const lag = (pa.n - 1) * cycle;
    const slots = new Set(a.needs.map((n) => n.slot));
    if (b.needs.some((n) => slots.has(n.slot))) continue;
    if (bindNeeds([], 0, lag, [...a.needs, ...b.needs], pools) === undefined) continue;
    const durA = lag + pa.food;
    const durB = lag + pb.food;
    a.dur = durA;
    a.range = { min: durA, max: durA };
    a.load = loadA;
    b.dur = durB;
    b.range = { min: durB, max: durB };
    b.load = loadB;
    a.succs[0] = { ...succ, pipelined: lag };
    const predIndex = b.preds.findIndex((e) => e.op === aPath);
    const pred = b.preds[predIndex];
    if (pred !== undefined) b.preds[predIndex] = { ...pred, pipelined: lag };
  }
}

function poolsOf(equipment: ScheduleOptions["equipment"]): Pools {
  const capacity = new Map<string, number>();
  const vessels = new Set<string>();
  for (const item of equipment?.kitchen.items ?? []) {
    const units = item.holds === "unlimited" ? Infinity : item.count * item.holds;
    capacity.set(item.type, (capacity.get(item.type) ?? 0) + units);
    if (equipment?.registry.types.get(item.type)?.vessel) vessels.add(item.type);
  }
  return { capacity, vessels };
}

/** The kitchen's stateful lanes: types with a preheat time, one entry per item. */
function statefulLanes(opts: ScheduleOptions): StatefulLanes {
  const lanes = new Map<string, Stateful>();
  if (!opts.equipment) return lanes;
  for (const item of opts.equipment.kitchen.items) {
    const preheat = opts.equipment.registry.types.get(item.type)?.preheat;
    const p = preheat === undefined ? undefined : span(preheat);
    if (!p) continue;
    const prev = lanes.get(item.type);
    const holds = item.holds === "unlimited" ? Infinity : item.holds;
    lanes.set(item.type, {
      items: [...(prev?.items ?? []), ...Array.from({ length: item.count }, () => holds)],
      preheat: prev?.preheat ?? p,
    });
  }
  return lanes;
}

function needsOf(
  x: XNode,
  lib: Library,
  equipment: NonNullable<ScheduleOptions["equipment"]>,
  pools: Pools,
  stateful: StatefulLanes,
  issues: string[],
): { needs: Want[]; heat: RawHeat[] } {
  if (x.node.kind !== "op") return { needs: [], heat: [] };
  const node = x.node;
  const reg = equipment.registry;
  const attended = (type: string) => equipment.kitchen.items.some((i) => i.type === type && !i.unattended);
  const impl = lib.implementations.get(x.impl);
  const prefix = x.path.slice(0, x.path.lastIndexOf("/") + 1);
  const hot = new Map<string, { n: number; slots: string[] }>();
  const pooled = new Map<string, { lanes: readonly string[]; slots: [string, number][] }>();
  for (const slot of node.uses ?? []) {
    const spec = impl?.equipment?.[slot];
    if (!impl || !spec) continue;
    const types = slotTypes(spec).filter((t) => reg.byName.has(t));
    if (!types.length || types.every((t) => reg.byName.get(t)!.consumable)) continue;
    const serving = [...pools.capacity.keys()].filter((have) => types.some((t) => canServe(reg, have, t)));
    const [first] = serving;
    if (first === undefined) {
      issues.push(`${prefix}${slot}: the kitchen has no ${types.join(" or ")}`);
      continue;
    }
    const count = slotCount(spec["count"], impl, x);
    if (stateful.has(first)) {
      const u = hot.get(first) ?? { n: 0, slots: [] };
      hot.set(first, { n: u.n + count, slots: [...u.slots, slot] });
      continue;
    }
    // A slot first served by a type that is safe to leave is never moved onto one that isn't.
    const lanes = serving.filter((l) => !stateful.has(l) && (attended(first) || !attended(l)));
    const key = lanes.join(" ");
    const slots = pooled.get(key)?.slots ?? [];
    pooled.set(key, { lanes, slots: [...slots, [prefix + slot, count]] });
  }
  const needs: Want[] = [];
  const heat: RawHeat[] = [];
  for (const { lanes, slots } of pooled.values()) {
    const capacity = lanes.reduce((s, l) => s + must(pools.capacity, l), 0);
    const n = slots.reduce((s, [, count]) => s + count, 0);
    if (n > capacity)
      issues.push(`${slots.map(([s]) => s).join(", ")}: needs ${n} ${lanes.join(" or ")}, the kitchen has ${capacity}`);
    let left = capacity;
    for (const [slot, count] of slots) {
      const units = Math.min(count, left);
      left -= units;
      needs.push({ slot, lanes, units });
    }
  }
  for (const [lane, { n, slots }] of hot) {
    const holds = Math.max(...stateful.get(lane)!.items);
    if (n > holds)
      issues.push(
        `${slots.map((sl) => prefix + sl).join(", ")}: needs ${n} places in one ${lane}, which holds ${holds}`,
      );
    const sets = slots.map((sl) => node.effects?.[sl]).find((v) => v !== undefined);
    const state = sets ?? slots.map((sl) => node.settings?.[sl]).find((v) => v !== undefined);
    heat.push({
      lane,
      state,
      sets: sets !== undefined,
      exclusive: sets !== undefined && node.technique === "preheat",
      units: Math.min(n, holds),
    });
  }
  return { needs, heat };
}

/** The most units of `lane` taken at any moment of [start, end). */
function peak(placed: readonly Placed[], lane: string, start: number, end: number): number {
  if (end <= start) return 0;
  const over = placed.filter((x) => x.start < end && x.end > start && x.end > x.start);
  const units = (x: Placed) => x.needs.filter((n) => n.lane === lane).reduce((a, n) => a + n.units, 0);
  return Math.max(
    0,
    ...[start, ...over.map((x) => x.start).filter((s) => s > start)].map((t) =>
      over.filter((x) => x.start <= t && x.end > t).reduce((s, x) => s + units(x), 0),
    ),
  );
}

/** `bindNeeds()` for a task that is placed whether or not it fits. */
const overbooked = (
  placed: readonly Placed[],
  start: number,
  end: number,
  wants: readonly Want[],
  pools: Pools,
): Need[] => bindNeeds(placed, start, end, wants, pools, new Map(), new Set(), true) ?? [];

/**
 * Binds each want to kitchen types with room during [start, end), trying `prefer`'s type for its slot first and
 * the types in `avoid` last.
 * Undefined when one doesn't fit, unless `force`, which overbooks the preferred type.
 */
function bindNeeds(
  placed: readonly Placed[],
  start: number,
  end: number,
  wants: readonly Want[],
  pools: Pools,
  prefer: ReadonlyMap<string, string> = new Map(),
  avoid: ReadonlySet<string> = new Set(),
  force = false,
): Need[] | undefined {
  const bound = new Map<string, { units: number; slots: Map<string, number> }>();
  const take = (lane: string, slot: string, units: number) => {
    const b = bound.get(lane) ?? { units: 0, slots: new Map<string, number>() };
    b.slots.set(slot, units);
    bound.set(lane, { units: b.units + units, slots: b.slots });
  };
  // The least flexible slots choose first.
  for (const want of [...wants].sort((a, b) => a.lanes.length - b.lanes.length)) {
    const mine = prefer.get(want.slot);
    const rank = (lane: string) => (lane === mine ? 0 : avoid.has(lane) ? 2 : 1);
    const lanes = [...want.lanes].sort((a, b) => rank(a) - rank(b));
    let left = want.units;
    for (const lane of lanes) {
      const used = end <= start ? 0 : peak(placed, lane, start, end) + (bound.get(lane)?.units ?? 0);
      const units = Math.min(left, must(pools.capacity, lane) - used);
      if (units <= 0) continue;
      take(lane, want.slot, units);
      left -= units;
    }
    if (left > 0) {
      if (!force) return undefined;
      for (const lane of lanes.slice(0, 1)) take(lane, want.slot, left);
    }
  }
  return [...bound].map(([lane, { units, slots }]) => ({
    lane,
    capacity: must(pools.capacity, lane),
    units,
    ...(pools.vessels.has(lane) ? { vessels: slots } : {}),
  }));
}

/**
 * Whether a cook may leave the step: every kitchen type it uses is unattended-safe, and its Technique isn't marked
 * never unattended. Without a kitchen, equipment constrains nothing, so the Technique alone decides.
 */
function leaveSafe(x: XNode, needs: readonly Want[], heat: readonly RawHeat[], opts: ScheduleOptions): boolean {
  const kitchen = opts.equipment?.kitchen;
  const technique = x.node.kind === "op" ? opts.lexicon?.techniques.get(x.node.technique) : undefined;
  if (technique?.never_unattended === true) return false;
  if (kitchen === undefined) return true;
  for (const lane of new Set([...needs.flatMap((n) => n.lanes.slice(0, 1)), ...heat.map((h) => h.lane)]))
    if (kitchen.items.some((item) => item.type === lane && !item.unattended)) return false;
  return true;
}

function slotCount(count: unknown, impl: Implementation, x: XNode): number {
  if (typeof count !== "string") return 1;
  const per = parsePer(count);
  if (!per) return Math.max(1, Math.ceil(num(parseQuantity(count).terms[0]!.lo)));
  const param = Object.values(impl.params).find(
    (p) => p.kind !== "state" && parseQuantity(p.default).terms[0]?.unit === per.per,
  );
  const value = param ? num(parseQuantity(param.default).terms[0]!.lo) * num(x.factor) : 1;
  return Math.max(1, Math.ceil(num(per.count) * value - 1e-9));
}

/** The producer's storage: its own, else its Implementation output's, else the Product's. */
function storageFor(p: XNode, lib: Library): readonly StorageEntry[] | undefined {
  if (p.node.kind === "op" && p.node.storage) return p.node.storage;
  const impl = lib.implementations.get(p.impl);
  const local = p.path.slice(p.path.lastIndexOf("/") + 1);
  const port = impl && Object.entries(impl.outputs).find(([, o]) => nodeOfRef(o.from) === local)?.[0];
  if (!impl || !port) return undefined;
  const product = impl.produces.find((x) => x.port === port)?.product;
  return impl.outputs[port]!.storage ?? (product ? madeStorage(storageOf(lib, product)) : undefined);
}

/**
 * As made if listed, else the most lenient condition (choosing and entering a condition is #30).
 * Where no max is written, one is imputed by condition from USDA FSIS guidance (operator, 2026-11-01, #10):
 * out of refrigeration 2 hours (the Danger Zone rule; as made, or any other condition), refrigerated
 * leftovers 3 days (FSIS: 3 to 4), frozen 3 months (FSIS: 3 to 4, for quality).
 */
function limitOf(storage: readonly StorageEntry[] | undefined): Limit {
  if (!storage) return limitOfEntry(undefined);
  const asMade = storage.find((s) => !s.condition);
  return asMade ? limitOfEntry(asMade) : longest(storage.map(limitOfEntry));
}

/** A limit that is there: every storage entry has one, written or imputed. */
interface Kept extends Limit {
  readonly max: number;
}

/** One entry's limit: its `max`, else the imputed one. */
const limitOfEntry = (s: StorageEntry | undefined): Kept =>
  s?.max !== undefined ? { max: seconds(s.max), imputed: false } : { max: IMPUTED(s?.condition), imputed: true };

const longest = (limits: readonly Kept[]): Kept =>
  limits.reduce((best, l) => (l.max > best.max || (l.max === best.max && best.imputed && !l.imputed) ? l : best), {
    max: 0,
    imputed: true,
  });

/**
 * What a listed condition adds over the as-made entry: its longest limit, when that is longer. A condition with
 * no `max` counts only if it imputes more than the out-of-refrigeration 2 hours.
 */
function aheadOf(storage: readonly StorageEntry[] | undefined): Limit | undefined {
  const asMade = storage?.find((s) => !s.condition);
  if (!storage || !asMade) return undefined;
  const listed = storage.filter(
    (s) => s.condition && (s.max !== undefined || IMPUTED(s.condition) > IMPUTED(undefined)),
  );
  if (!listed.length) return undefined;
  const best = longest(listed.map(limitOfEntry));
  return best.max > limitOfEntry(asMade).max ? best : undefined;
}

const IMPUTED = (condition: string | undefined): number =>
  condition && /fridge|refrigerat/i.test(condition)
    ? 3 * 86400
    : condition && /freez/i.test(condition)
      ? 3 * 2629800
      : 2 * 3600;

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
function buildGroups(ops: Map<string, Op>, forced: Map<string, number>, pools: Pools): Group[] {
  const seen = new Set<string>();
  const groups: Group[] = [];
  for (const path of [...ops.keys()].sort(cmpStr)) {
    if (seen.has(path)) continue;
    const members = new Set([path]);
    const queue = [path];
    while (queue.length) {
      const op = ops.get(queue.shift()!)!;
      for (const e of [...op.succs, ...op.preds])
        if ((e.max === 0 || e.pipelined !== undefined) && !members.has(e.op)) {
          members.add(e.op);
          queue.push(e.op);
        }
    }
    const local = new Map<string, Placed>();
    while (local.size < members.size) {
      const next = [...members]
        .filter((p) => !local.has(p) && ops.get(p)!.succs.every((s) => !members.has(s.op) || local.has(s.op)))
        .sort(cmpStr)[0]!;
      const op = ops.get(next)!;
      const upper =
        Math.min(
          0,
          ...op.succs
            .filter((s) => members.has(s.op))
            .map((s) => must(local, s.op).start + lagOf(s, must(ops, s.op), must(ops, s.op).dur).first),
        ) - op.dur;
      const placed = [...local.values()];
      const at = (c: number): Placed | undefined => {
        const needs = bindNeeds(placed, c, c + op.dur, op.needs, pools);
        const own = needs && {
          path: next,
          start: c,
          end: c + op.dur,
          load: op.load,
          needs,
          heat: [],
          station: op.station,
          tethered: op.tethered,
          raw: op.raw,
        };
        return own && free(placed, c, c + op.dur, own) ? own : undefined;
      };
      const starts = [upper, ...placed.map((x) => x.start - op.dur)].filter((c) => c <= upper).sort((a, b) => b - a);
      let own: Placed | undefined;
      for (const c of starts) if ((own = at(c))) break;
      if (!own) throw new Error(`schedule: no room for ${next}`);
      local.set(next, own);
    }
    const top = Math.max(...[...local.values()].map((x) => x.end));
    for (const [p, x] of local)
      for (const s of ops.get(p)!.succs)
        if (local.has(s.op))
          forced.set(
            `${p}→${s.op}`,
            must(local, s.op).start + lagOf(s, must(ops, s.op), must(ops, s.op).dur).last - x.end,
          );
    for (const p of members) seen.add(p);
    groups.push({
      offsets: new Map([...local].map(([p, x]) => [p, x.start - top])),
      key: [...members].sort(cmpStr)[0]!,
    });
  }
  return groups;
}

// ---- placement ----

function place(
  ops: Map<string, Op>,
  groups: readonly Group[],
  rule: "perishable" | "critical" | "heat",
  mode: Mode,
  windows: readonly Window[],
  stateful: StatefulLanes,
  pools: Pools,
  keep: boolean,
  move: number,
  wash: number,
): Placed[] {
  const groupOf = new Map<string, Group>();
  for (const g of groups) for (const p of g.offsets.keys()) groupOf.set(p, g);
  const head = heads(ops);
  const groupHead = (g: Group) => Math.max(...[...g.offsets].map(([p, off]) => head.get(p)! + off));
  const perish = (g: Group) =>
    Math.min(
      Infinity,
      ...[...g.offsets.keys()]
        .flatMap((p) => [
          ...ops
            .get(p)!
            .succs.filter((s) => groupOf.get(s.op) !== g)
            .map((s) => s.max ?? Infinity),
          ops.get(p)!.deadline?.max ?? Infinity,
        ])
        .filter((m) => m > 0),
    );
  // How long the group holds stateful items (an oven, a water bath): the longest goes first, so short runs at
  // other states fit around it and runs at its state can share it.
  const heatHeld = (g: Group) =>
    [...g.offsets.keys()].reduce((s, p) => s + (ops.get(p)!.heat.length ? ops.get(p)!.dur : 0), 0);
  const priority = (g: Group): number[] =>
    rule === "perishable"
      ? [perish(g), -groupHead(g)]
      : rule === "heat"
        ? [-heatHeld(g), perish(g), -groupHead(g)]
        : [-groupHead(g)];

  const placed = new Map<string, Placed>();
  const done = new Set<Group>();
  while (done.size < groups.length) {
    const ready = groups.filter(
      (g) =>
        !done.has(g) &&
        [...g.offsets.keys()].every((p) => ops.get(p)!.succs.every((s) => groupOf.get(s.op) === g || placed.has(s.op))),
    );
    if (!ready.length) throw new Error("schedule: cycle among groups");
    // A group whose control partners are placed can be pinned to them, so it goes first; otherwise the rule decides.
    const partnersPlaced = (g: Group) =>
      [...g.offsets.keys()].every((p) => {
        const op = ops.get(p);
        return op !== undefined && op.control.every((c) => placed.has(c.op));
      });
    // Keeping vessels free: a step whose output a placed step takes from its vessel goes next, so nothing lands between.
    const holdsFor = (g: Group) =>
      keep &&
      [...g.offsets.keys()].some((p) =>
        must(ops, p).succs.some(
          (s) =>
            placed.has(s.op) &&
            must(ops, s.op).needs.some((w) => must(ops, p).needs.some((mine) => mine.slot === w.slot)),
        ),
      );
    ready.sort(
      (a, b) =>
        Number(!partnersPlaced(a)) - Number(!partnersPlaced(b)) ||
        Number(!holdsFor(a)) - Number(!holdsFor(b)) ||
        cmpNums(priority(a), priority(b)) ||
        cmpStr(a.key, b.key),
    );
    const g = ready[0]!;
    const members = [...g.offsets].map(([p, off]) => ({ op: ops.get(p)!, off }));
    let upper = Infinity;
    let lower = -Infinity;
    for (const { op, off } of members) {
      if (!op.succs.length || op.deadline) upper = Math.min(upper, (op.deadline?.at ?? 0) - off - op.dur);
      if (op.deadline?.max !== undefined) lower = Math.max(lower, op.deadline.at - op.deadline.max - off - op.dur);
      for (const s of op.succs) {
        if (groupOf.get(s.op) === g) continue;
        const c = must(placed, s.op);
        const lag = lagOf(s, must(ops, s.op), c.end - c.start);
        upper = Math.min(upper, c.start + lag.first - off - op.dur);
        if (s.max !== undefined) lower = Math.max(lower, c.start + lag.last - s.max - off - op.dur);
      }
    }
    const all = [...placed.values()];
    /** The group's members placed at `anchor`, each as long as its windows allow, each stateful need bound to the first item that takes it; undefined if anything doesn't fit. */
    const tryAt = (anchor: number, reserve = keep, enforceGap = true): Placed[] | undefined => {
      const out: Placed[] = [];
      for (const { op, off } of members) {
        const asked = anchor + off;
        // A lone step that is safe to leave may be shortened within its range to end where it was asked to (#381).
        const squeezed =
          members.length === 1 && windowSpan(windows, op, asked) === undefined
            ? squeeze(windows, op, asked)
            : undefined;
        const start = squeezed?.start ?? asked;
        const dur = squeezed?.dur ?? windowSpan(windows, op, start);
        if (dur === undefined) return undefined;
        const end = start + dur;
        // A step stretched to reach a window still has to finish before what draws on it.
        const drawsAt = (s: Edge) => {
          const c = placed.get(s.op);
          return c ? c.start + lagOf(s, must(ops, s.op), c.end - c.start).first : Infinity;
        };
        if (dur !== op.dur && op.succs.some((s) => drawsAt(s) < end)) return undefined;
        if (
          enforceGap &&
          all.some((x) =>
            closeAtStations(
              x,
              { path: op.x.path, load: op.load, start, end, station: op.station, raw: op.raw },
              move,
              wash,
            ),
          )
        )
          return undefined;
        const ctx = [...all, ...out];
        const avoid = reserve ? awaited(ops, placed, op) : undefined;
        const needs = bindNeeds(ctx, start, end, op.needs, pools, preferred(op, placed), avoid);
        if (
          !needs ||
          !free(ctx, start, end, {
            path: op.x.path,
            load: op.load,
            needs,
            station: op.station,
            tethered: op.tethered,
          })
        )
          return undefined;
        const heat = bindHeat(ctx, { path: op.x.path, start, end }, op.heat, stateful);
        if (!heat) return undefined;
        const own = {
          path: op.x.path,
          start,
          end,
          load: op.load,
          needs,
          heat,
          station: op.station,
          tethered: op.tethered,
          raw: op.raw,
        };
        out.push(own);
        for (const slice of additionsOf(op, start, end)) {
          // The cook has to be there for it, even in a step that could be left.
          if (slice.load > 0 && windows.length && !inside(windows, slice.start, slice.end)) return undefined;
          if (enforceGap && all.some((x) => closeAtStations(x, slice, move, wash))) return undefined;
          if (!free([...all, ...out], slice.start, slice.end, slice)) return undefined;
          out.push(slice);
        }
      }
      if (reserve) {
        const at = new Map([...placed, ...out.map((p) => [p.path, p] as const)]);
        const mine = new Set(out.map((p) => p.path));
        for (const h of heldIn(ops, at).filter((h) => mine.has(h.by))) {
          const span = { load: 0, needs: [h.need] };
          if (!free([...all, ...out], h.start, h.end, span)) return undefined;
          out.push({ ...span, path: `hold@${h.by} ${h.slot}`, start: h.start, end: h.end, heat: [], hold: true });
        }
      }
      return out;
    };
    // Besides the upper bound and just before each placed task, a heated item may need room for a preheat before a placed task.
    const lead = (op: Op) => Math.max(0, ...op.heat.map((h) => h.lead));
    const earliest = Math.min(0, ...all.map((x) => x.start));
    // Before everything, with room for any member's preheat: fits unless the group's own members clash over an item.
    const first = Math.min(upper, earliest - Math.max(0, ...members.map(({ op, off }) => lead(op) + op.dur + off)));
    // A task that has to stay inside a window, or reach one, is at its latest against an edge: try each edge for every member.
    const edges = windows.flatMap((w) => w);
    const candidates = [
      ...new Set([
        upper,
        first,
        ...all.flatMap((x) =>
          members.flatMap(({ op, off }) => [
            x.start - op.dur - off,
            ...(move > 0 ? [x.start - op.dur - off - move] : []),
            ...(wash > 0
              ? [x.start - op.dur - off - wash, ...(move > 0 ? [x.start - op.dur - off - wash - move] : [])]
              : []),
            ...(op.heat.length && x.heat.length ? [x.start - lead(op) - op.dur - off] : []),
          ]),
        ),
        ...members.flatMap(({ op, off }) => edges.flatMap((edge) => [edge - off, edge - off - op.dur])),
      ]),
    ]
      .filter((c) => c <= upper)
      .sort((a, b) => b - a);
    // A control edge with a placed partner fixes the group's anchor; the data bounds still have to allow it.
    const pinned = controlStart(members, placed);
    const pinnedFit =
      pinned !== undefined && pinned <= upper && pinned >= lower ? tryAt(pinned, keep, false) : undefined;
    let fit: Placed[] | undefined = pinnedFit;
    if (!fit) for (const c of candidates) if ((fit = tryAt(c))) break;
    // Where no slot keeps the vessel free, the storage limits win: place it anyway, and the timeline says so.
    if (!fit && keep) for (const c of candidates) if ((fit = tryAt(c, false))) break;
    if (!fit) {
      const forcedFit = members.map(({ op, off }) => ({
        path: op.x.path,
        start: first + off,
        end: first + off + op.dur,
        load: op.load,
        needs: overbooked([], first + off, first + off + op.dur, op.needs, pools),
        station: op.station,
        tethered: op.tethered,
        raw: op.raw,
        heat: op.heat.map((h) => ({
          lane: h.lane,
          item: 0,
          state: h.state,
          sets: h.sets,
          units: h.exclusive ? stateful.get(h.lane)!.items[0]! : h.units,
          lead: h.lead,
        })),
      }));
      fit = [...forcedFit, ...members.flatMap(({ op, off }) => additionsOf(op, first + off, first + off + op.dur))];
    }
    if (pinnedFit === undefined && mode === "relaxed" && members.some((m) => m.op.load > 0)) {
      const steps = Array.from({ length: RELAXED_REACH / RELAXED_STEP + 1 }, (_, i) => upper - i * RELAXED_STEP);
      const inWindow = (c: number) => members.every(({ op, off }) => windowSpan(windows, op, c + off) !== undefined);
      for (const c of [...new Set([...candidates, ...steps])]
        .filter((c) => c <= upper && c >= lower && inWindow(c))
        .sort((a, b) => b - a)) {
        const calm = headroom(
          all,
          members.flatMap(({ op, off }) => [
            { start: c + off, end: c + off + op.dur, load: op.load },
            ...additionsOf(op, c + off, c + off + op.dur),
          ]),
        )
          ? tryAt(c)
          : undefined;
        if (calm) {
          fit = calm;
          break;
        }
      }
    }
    for (const p of fit) placed.set(p.path, p);
    done.add(g);
  }
  return [...placed.values()].filter((p) => !p.hold);
}

/** The types a placed step will take food from, for another step than `op` that isn't placed yet. */
function awaited(ops: Map<string, Op>, placed: ReadonlyMap<string, Placed>, op: Op): Set<string> {
  const lanes = new Set<string>();
  for (const [path, taker] of placed) {
    for (const need of taker.needs) {
      for (const slot of need.vessels?.keys() ?? []) {
        const from = (ops.get(path)?.preds ?? []).filter((e) => must(ops, e.op).needs.some((w) => w.slot === slot));
        if (from.some((e) => e.op !== op.x.path && !placed.has(e.op))) lanes.add(need.lane);
      }
    }
  }
  return lanes;
}

/** The vessel type each of the op's slots is taken from by a placed step that draws on it. */
function preferred(op: Op, placed: ReadonlyMap<string, Placed>): Map<string, string> {
  return new Map(
    op.succs.flatMap((s) =>
      (placed.get(s.op)?.needs ?? []).flatMap((n) =>
        [...(n.vessels?.keys() ?? [])].map((slot) => [slot, n.lane] as const),
      ),
    ),
  );
}

/**
 * Where the group's control edges fix its anchor (its latest member start), given the partners placed: undefined
 * when none of them is placed yet, or when two edges ask for different anchors (the data bounds decide then).
 */
function controlStart(
  members: readonly { readonly op: Op; readonly off: number }[],
  at: ReadonlyMap<string, Placed>,
): number | undefined {
  let anchor: number | undefined;
  for (const { op, off } of members)
    for (const c of op.control) {
      const partner = at.get(c.op);
      if (!partner) continue;
      const start = (c.kind === "start-when" ? partner.start + c.offset : partner.end - op.dur) - off;
      if (anchor === undefined) anchor = start;
      else if (anchor !== start) return undefined;
    }
  return anchor;
}

/** Longest chain of typical durations before each op starts. */
function heads(ops: Map<string, Op>): Map<string, number> {
  const memo = new Map<string, number>();
  const visit = (p: string): number => {
    const known = memo.get(p);
    if (known !== undefined) return known;
    memo.set(p, 0);
    const me = must(ops, p);
    const v = Math.max(0, ...me.preds.map((q) => visit(q.op) + must(ops, q.op).dur - lagOf(q, me, me.dur).first));
    memo.set(p, v);
    return v;
  };
  for (const p of ops.keys()) visit(p);
  return memo;
}

interface TetherTask {
  readonly path?: string | undefined;
  readonly load: number;
  readonly station?: string | undefined;
  readonly tethered?: true | undefined;
  readonly addition?: { readonly to: string } | undefined;
}

/** The step a task belongs to: an interjection's slice belongs to the step it enters. */
const stepOfTask = (t: TetherTask): string | undefined => t.addition?.to ?? t.path;

/** Whether two overlapping tasks break a tethered technique's station restriction (#396). */
function breaksTether(a: TetherTask, b: TetherTask): boolean {
  const [stepA, stepB] = [stepOfTask(a), stepOfTask(b)];
  if (stepA !== undefined && stepA === stepB) return false;
  if (!(a.tethered === true && b.load > 0) && !(b.tethered === true && a.load > 0)) return false;
  return a.station === undefined || b.station === undefined || a.station !== b.station;
}

interface GapTask extends TetherTask {
  readonly start: number;
  readonly end: number;
  readonly raw?: true | undefined;
}

/** Seconds two tasks must leave between them: the walk across stations, plus the wash when the earlier one handled raw food. */
function gapNeeded(earlier: GapTask, later: GapTask, move: number, wash: number): number {
  const walk =
    earlier.station !== undefined && later.station !== undefined && earlier.station !== later.station ? move : 0;
  return walk + (wash > 0 && earlier.raw === true ? wash : 0);
}

/** Whether two loaded tasks of different steps that don't overlap leave less than the gap they need between them. */
function closeAtStations(a: GapTask, b: GapTask, move: number, wash: number): boolean {
  if (!(a.load > 0 && a.end > a.start)) return false;
  if (!(b.load > 0 && b.end > b.start)) return false;
  const [stepA, stepB] = [stepOfTask(a), stepOfTask(b)];
  if (stepA !== undefined && stepA === stepB) return false;
  if (a.start < b.end && b.start < a.end) return false;
  const [earlier, later] = a.end <= b.start ? [a, b] : [b, a];
  const gap = later.start - earlier.end;
  const needed = gapNeeded(earlier, later, move, wash);
  return needed > 0 && gap < needed;
}

/** Whether [start, end) fits the cook, every pool the op needs, and any tether, given what's placed. */
function free(
  placed: readonly Placed[],
  start: number,
  end: number,
  op: TetherTask & { readonly needs: readonly Need[] },
  checkTether = true,
): boolean {
  if (end <= start) return true;
  const over = placed.filter((x) => x.start < end && x.end > start && x.end > x.start);
  if (!over.length) return true;
  const points = [start, ...over.map((x) => x.start).filter((s) => s > start)];
  for (const t of points) {
    const at = over.filter((x) => x.start <= t && x.end > t);
    if (checkTether && at.some((x) => breaksTether(op, x))) return false;
    if (op.load > 0 && at.reduce((s, x) => s + x.load, 0) + op.load > 100) return false;
    for (const need of op.needs) {
      const used = at.reduce(
        (s, x) => s + x.needs.filter((n) => n.lane === need.lane).reduce((a, n) => a + n.units, 0),
        0,
      );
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

// ---- stateful items (#26): one state at a time, racks as capacity, a preheat before each run of a state ----

const holdsOf = (stateful: StatefulLanes, lane: string, item: number) => stateful.get(lane)?.items[item] ?? 1;

/** One task's use of one item. */
interface Slice {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly units: number;
  readonly state: string;
  readonly sets: boolean;
  readonly lead: number;
}

const slicesOf = (placed: readonly Placed[], lane: string, item: number): Slice[] =>
  placed.flatMap((p) =>
    p.end > p.start
      ? p.heat
          .filter((h) => h.lane === lane && h.item === item)
          .map((h) => ({
            path: p.path,
            start: p.start,
            end: p.end,
            units: h.units,
            state: h.state,
            sets: h.sets,
            lead: h.lead,
          }))
      : [],
  );

/** At a shared start, steps that set the state come before steps that need it. */
const byHeatStart = (a: Slice, b: Slice) =>
  a.start - b.start || Number(b.sets) - Number(a.sets) || cmpStr(a.path, b.path);

/** Consecutive uses of each state on one item, including across idle gaps. */
function heatRuns(slices: Slice[]): [Slice, ...Slice[]][] {
  const runs: [Slice, ...Slice[]][] = [];
  for (const t of slices.sort(byHeatStart)) {
    const run = runs.at(-1);
    if (run && run[0].state === t.state) run.push(t);
    else runs.push([t]);
  }
  return runs;
}

/**
 * Problems on one item: over capacity, two states at once, and runs of a state that nothing heats it
 * for. Placement reserves room for a missing preheat and validation reports it. A replan already
 * orders the planned preheats, so a candidate slot only needs the simultaneous-use checks.
 */
function itemProblems(
  slices: readonly Slice[],
  holds: number,
  name: string,
  check: "reserve" | "validate" | "overlap",
): string[] {
  const out: string[] = [];
  const order = [...slices].sort(byHeatStart);
  let state: string | undefined;
  order.forEach((t, i) => {
    const at = order.slice(0, i).filter((x) => x.end > t.start);
    if (at.reduce((s, x) => s + x.units, 0) + t.units > holds) out.push(`${t.path}: over-books the ${name}`);
    const clash = at.find((x) => x.state !== t.state);
    if (clash)
      out.push(`${t.path}: needs the ${name} at ${setting(t.state)} while ${clash.path} needs ${setting(clash.state)}`);
    if (check === "overlap" || t.state === state) return;
    state = t.state;
    if (t.sets) return;
    if (check === "validate") out.push(`${t.path}: the ${name} isn't heated to ${setting(t.state)} first`);
    else {
      const blocker = order.find((x) => x !== t && x.start < t.start && x.end > t.start - t.lead);
      if (blocker) out.push(`${t.path}: no room to heat the ${name} to ${setting(t.state)} after ${blocker.path}`);
    }
  });
  return out;
}

/** Binds each heat need to the first item where the task fits, given what's placed; undefined if one doesn't fit anywhere. */
function bindHeat(
  placed: readonly Placed[],
  at: { readonly path: string; readonly start: number; readonly end: number },
  needs: readonly HeatNeed[],
  stateful: StatefulLanes,
): Heat[] | undefined {
  const out: Heat[] = [];
  for (const need of needs) {
    const lane = stateful.get(need.lane)!;
    const item = lane.items.findIndex((holds, i) => {
      const units = need.exclusive ? holds : need.units;
      if (units > holds) return false;
      const me = { ...at, units, state: need.state, sets: need.sets, lead: need.lead };
      const others = slicesOf(placed, need.lane, i);
      return !itemProblems([...others, me], holds, need.lane, "reserve").length;
    });
    if (item < 0) return undefined;
    out.push({
      lane: need.lane,
      item,
      state: need.state,
      sets: need.sets,
      units: need.exclusive ? lane.items[item]! : need.units,
      lead: need.lead,
    });
  }
  return out;
}

/** The inferred preheats: one before each run of a state on an item that no step of the recipe sets. */
function preheats(placed: readonly Placed[], stateful: StatefulLanes): Placed[] {
  const out: Placed[] = [];
  for (const [lane, { items, preheat }] of stateful) {
    items.forEach((holds, item) => {
      const name = resourceOf({ lane, item }, stateful);
      let n = 0;
      for (const [t] of heatRuns(slicesOf(placed, lane, item))) {
        if (t.sets) continue;
        out.push({
          path: `preheat@${name}${++n > 1 ? `#${n}` : ""}`,
          start: t.start - preheat.typ,
          end: t.start,
          load: 0,
          needs: [],
          heat: [{ lane, item, state: t.state, sets: true, units: holds, lead: preheat.typ }],
          inferred: { range: rangeOf(preheat) },
        });
      }
    });
  }
  return out;
}

/**
 * The inferred moves between two steps at different stations: for each loaded step B with a station whose latest
 * earlier loaded step ends at least a move before it at another station, a `move@<station>` right before B, or
 * right after that earlier step when the first place is outside the windows or breaks a tether.
 */
function movesFor(placed: readonly Placed[], move: number, windows: readonly Window[]): Placed[] {
  if (move <= 0) return [];
  const loaded = placed.filter((p) => !p.addition && p.load > 0 && p.end > p.start);
  const ordered = loaded
    .filter((p) => p.station !== undefined)
    .sort((a, b) => a.start - b.start || cmpStr(a.path, b.path));
  const numbers = new Map<string, number>();
  const out: Placed[] = [];
  for (const b of ordered) {
    const station = b.station;
    if (station === undefined) continue;
    const earlier = loaded.filter((p) => p !== b && p.start < b.start);
    if (!earlier.length) continue;
    const E = Math.max(...earlier.map((p) => p.end));
    if (E > b.start || b.start - E < move) continue;
    const from = earlier.filter((p) => p.end === E).sort((a, b) => cmpStr(a.path, b.path))[0];
    if (from === undefined || from.station === undefined || from.station === station) continue;
    if (placed.some((p) => p.load === 0 && p.end > p.start && E <= p.start && p.end <= b.start)) continue;
    let at: readonly [number, number] | undefined;
    for (const [start, end] of [
      [b.start - move, b.start],
      [E, E + move],
    ] as const) {
      if (windows.length && !inside(windows, start, end)) continue;
      // An addition to a step running alongside needs the cook too.
      if (placed.some((x) => x.load > 0 && x.end > x.start && x.start < end && x.end > start)) continue;
      const candidate = { path: "move", load: 100, station, tethered: undefined };
      if (placed.some((x) => x.start < end && x.end > start && x.end > x.start && breaksTether(candidate, x))) continue;
      at = [start, end];
      break;
    }
    if (at === undefined) continue;
    const n = (numbers.get(station) ?? 0) + 1;
    numbers.set(station, n);
    out.push({
      path: `move@${station}${n > 1 ? `#${n}` : ""}`,
      start: at[0],
      end: at[1],
      load: 100,
      needs: [],
      heat: [],
      station,
      inferred: { range: { min: move, max: move } },
    });
  }
  return out;
}

/**
 * The inferred hand-washes (#422): for each step that handled raw food directly, a `wash@sink` task of `wash`
 * seconds before the cook's next loaded step, right after the raw step or else right before that next step.
 */
function washesFor(placed: readonly Placed[], wash: number, move: number, windows: readonly Window[]): Placed[] {
  if (wash <= 0) return [];
  const rawTasks = placed
    .filter((p) => p.raw === true && !p.addition)
    .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.path, b.path));
  const loadedSteps = placed
    .filter((p) => p.load > 0 && p.end > p.start && p.inferred === undefined)
    .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.path, b.path));
  const made: Placed[] = [];
  for (const r of rawTasks) {
    const step = stepOfTask(r);
    const n = loadedSteps.find((p) => p.start >= r.end && stepOfTask(p) !== step);
    if (n === undefined) continue;
    const walk = n.station !== undefined && r.station !== undefined && n.station !== r.station ? move : 0;
    const used = [...placed, ...made];
    for (const [start, end] of [
      [r.end, r.end + wash],
      [n.start - walk - wash, n.start - walk],
    ] as const) {
      if (start < r.end || end > n.start) continue;
      if (windows.length && !inside(windows, start, end)) continue;
      if (used.some((x) => x.load > 0 && x.end > x.start && x.start < end && x.end > start)) continue;
      const candidate = { path: "wash@sink", load: 100, station: "sink" };
      if (used.some((x) => x.start < end && x.end > start && x.end > x.start && breaksTether(candidate, x))) continue;
      made.push({
        path: "wash@sink",
        start,
        end,
        load: 100,
        needs: [],
        heat: [],
        station: "sink",
        inferred: { range: { min: wash, max: wash } },
      });
      break;
    }
  }
  return made
    .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.path, b.path))
    .map((p, i) => ({ ...p, path: `wash@sink${i > 0 ? `#${i + 1}` : ""}` }));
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

const loadIn = (tasks: readonly Span[], a: number, b: number) =>
  tasks.reduce((s, t) => s + t.load * Math.max(0, Math.min(b, t.end) - Math.max(a, t.start)), 0);

// ---- goals and validation ----

function measure(ops: Map<string, Op>, placed: readonly Placed[]): Goals {
  const at = new Map(placed.map((p) => [p.path, p]));
  let F = 0;
  for (const op of ops.values()) {
    const me = at.get(op.x.path)!;
    for (const s of op.succs) {
      const c = must(at, s.op);
      if (s.max) F += (c.start + lagOf(s, must(ops, s.op), c.end - c.start).last - me.end) / s.max;
    }
    if (op.deadline?.max) F += (op.deadline.at - me.end) / op.deadline.max;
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

/** Hard-constraint violations: order, waits beyond storage (or beyond what a no-wait group forces), outputs not ready by T, over-booked resources, stateful items at the wrong state, and steps outside the cook's availability. */
const IMPUTED_NOTE = " (imputed: no storage limit is written; set one on the recipe)";

function validate(
  ops: Map<string, Op>,
  placed: readonly Placed[],
  forced: ReadonlyMap<string, number>,
  stateful: StatefulLanes,
  windows: readonly Window[],
): string[] {
  const at = new Map(placed.map((p) => [p.path, p]));
  const out: string[] = [];
  for (const op of ops.values()) {
    const me = at.get(op.x.path)!;
    out.push(...windowProblem(windows, { node: op.x.path, load: op.load, safe: op.safe }, me));
    for (const c of op.control) {
      const partner = at.get(c.op);
      if (!partner) continue;
      if (c.kind === "start-when") {
        const gap = me.start - (partner.start + c.offset);
        if (gap !== 0)
          out.push(
            `${op.x.path}: should start ${c.offset ? `${fmt(c.offset)} after ${c.op}` : `when ${c.op}`} starts, but starts ${fmt(Math.abs(gap))} ${gap > 0 ? "later" : "earlier"}`,
          );
      } else {
        const gap = me.end - partner.end;
        if (gap !== 0)
          out.push(
            `${op.x.path}: should finish together with ${c.op}, but ends ${fmt(Math.abs(gap))} ${gap > 0 ? "later" : "earlier"}`,
          );
      }
    }
    for (const s of op.succs) {
      const c = must(at, s.op);
      const lag = lagOf(s, must(ops, s.op), c.end - c.start);
      const wait = c.start + lag.last - me.end;
      const allowed = s.max === undefined ? undefined : Math.max(s.max, forced.get(`${op.x.path}→${s.op}`) ?? 0);
      if (c.start + lag.first < me.end)
        out.push(s.enters ? `${s.op} needs ${op.x.path} before it ends` : `${s.op} starts before ${op.x.path} ends`);
      else if (allowed !== undefined && wait > allowed)
        out.push(
          `${op.x.path}: waits ${fmt(wait)} for ${s.op}, but keeps ${fmt(s.max!)}${s.imputed ? IMPUTED_NOTE : ""}`,
        );
    }
    if (op.deadline) {
      if (me.end > op.deadline.at) out.push(`${op.x.path}: ends after serving`);
      else if (op.deadline.max !== undefined && op.deadline.at - me.end > op.deadline.max)
        out.push(
          `${op.x.path}: ready ${fmt(op.deadline.at - me.end)} before serving, but keeps ${fmt(op.deadline.max)}${op.deadline.imputed ? IMPUTED_NOTE : ""}`,
        );
    }
  }
  // Loads only rise when a task starts, so checking each task against those that started before it covers every instant.
  const order = [...placed].sort((a, b) => a.start - b.start || cmpStr(a.path, b.path));
  order.forEach((p, i) => {
    if (!free(order.slice(0, i), p.start, p.end, p, false)) out.push(`${p.path}: over-books the cook or equipment`);
  });
  const tetherSeen = new Set<string>();
  const running = placed.filter((p) => p.end > p.start).sort((a, b) => a.start - b.start || cmpStr(a.path, b.path));
  for (let i = 0; i < running.length; i++) {
    const a = running[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < running.length; j++) {
      const b = running[j];
      if (b === undefined) continue;
      if (b.start >= a.end) break;
      if (!breaksTether(a, b)) continue;
      const aTethered = a.tethered === true;
      const tethered = aTethered ? a : b;
      const other = aTethered ? b : a;
      const otherPath = other.addition?.to ?? other.path;
      const tetheredPath = tethered.addition?.to ?? tethered.path;
      const key = [otherPath, tetheredPath].sort(cmpStr).join("\u0000");
      if (tetherSeen.has(key)) continue;
      tetherSeen.add(key);
      out.push(
        tethered.station === undefined
          ? `${otherPath}: needs the cook while ${tetheredPath} keeps them there`
          : `${otherPath}: needs the cook while ${tetheredPath} keeps them at the ${tethered.station}`,
      );
    }
  }
  out.push(...vesselProblems(ops, placed, at));
  for (const [lane, { items }] of stateful) {
    items.forEach((holds, item) =>
      out.push(...itemProblems(slicesOf(placed, lane, item), holds, resourceOf({ lane, item }, stateful), "validate")),
    );
  }
  return out;
}

/**
 * The availability-window problem of one task, if any: at most one, in the order hands-on work, a step that can't be
 * left alone, its start, then its end. A task that takes no time isn't checked.
 */
function windowProblem(
  windows: readonly Window[],
  op: { readonly node: string; readonly load: number; readonly safe: boolean },
  at: { readonly start: number; readonly end: number },
): string[] {
  if (!windows.length || at.end <= at.start || inside(windows, at.start, at.end)) return [];
  const node = op.node;
  if (op.load > 0) return [`${node}: needs the cook, but runs outside the availability windows`];
  if (!op.safe) return [`${node}: can't be left unattended, but runs while the cook is away`];
  if (!present(windows, at.start)) return [`${node}: starts while the cook is away`];
  if (!present(windows, at.end)) return [`${node}: ends while the cook is away, and can't stretch to a window`];
  return [];
}

/** The windows sorted and merged: ones that overlap or touch count as one. */
function windowsOf(available: readonly Window[] | undefined): readonly Window[] {
  const out: (readonly [number, number])[] = [];
  for (const [start, end] of [...(available ?? [])].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last !== undefined && start <= last[1]) out[out.length - 1] = [last[0], Math.max(last[1], end)];
    else out.push([start, end]);
  }
  return out;
}

/** Whether the cook is present at `t`: in a window, both edges counted. */
const present = (windows: readonly Window[], t: number): boolean =>
  windows.some(([start, end]) => start <= t && t <= end);

/** Whether the whole span lies inside one window. */
const inside = (windows: readonly Window[], start: number, end: number): boolean =>
  windows.some(([from, to]) => from <= start && end <= to);

/**
 * How long the task takes at `start`: its typical duration when the cook is present throughout, or at its start and
 * end for a step that is safe to leave, else a safe passive step's stretch to the nearest window edge, up to its
 * range's max. Undefined when the windows don't allow the task there.
 */
function windowSpan(windows: readonly Window[], op: Op, start: number): number | undefined {
  if (!windows.length || op.dur <= 0) return op.dur;
  const end = start + op.dur;
  if (op.load > 0 || !op.safe) return inside(windows, start, end) ? op.dur : undefined;
  if (present(windows, start) && present(windows, end)) return op.dur;
  if (!present(windows, start)) return undefined;
  const reach = windows
    .flatMap((w) => w)
    .filter((edge) => edge >= end && (op.range.max === undefined || edge - start <= op.range.max));
  return reach.length ? Math.min(...reach) - start : undefined;
}

/**
 * A step safe to leave that can't start at `start` because the cook is away, shortened to the least its range allows
 * so that it still ends where it would have, with the cook present at both ends. Undefined when that doesn't help.
 */
function squeeze(windows: readonly Window[], op: Op, start: number): { start: number; dur: number } | undefined {
  if (!windows.length || op.load > 0 || !op.safe || op.range.min <= 0 || op.range.min >= op.dur) return undefined;
  const end = start + op.dur;
  const from = end - op.range.min;
  return present(windows, from) && present(windows, end) ? { start: from, dur: op.range.min } : undefined;
}

/** @experimental */
export interface CriticalPath {
  /** Typical seconds along the longest chain of steps; a step with no duration counts 0. */
  readonly seconds: number;
  /** Steps on the longest chain, counting each step as one. */
  readonly steps: number;
  /** Steps in the expansion with no duration. */
  readonly untimed: number;
}

/**
 * The longest chain of steps through an expansion, ignoring the cook and the equipment: in typical seconds and in steps.
 * What the timeline would warn about for a step (a fallback duration) is pushed to `issues`; its summaries aren't,
 * since `untimed` counts the steps with no time and attention belongs to the cook.
 * @experimental
 */
export function criticalPath(exp: Expansion, lib: Library, issues: string[] = []): CriticalPath {
  const { ops, untimed } = buildOps(exp, lib, {}, statefulLanes({}), issues);
  const head = heads(ops);
  let seconds = 0;
  for (const [p, op] of ops) seconds = Math.max(seconds, (head.get(p) ?? 0) + op.dur);
  // The longest chain of ops through data and `after` predecessors, counting each as one.
  const memo = new Map<string, number>();
  const chain = (p: string): number => {
    const known = memo.get(p);
    if (known !== undefined) return known;
    memo.set(p, 1);
    const before = Math.max(0, ...(ops.get(p)?.preds ?? []).map((e) => chain(e.op)));
    memo.set(p, before + 1);
    return before + 1;
  };
  let steps = 0;
  for (const p of ops.keys()) steps = Math.max(steps, chain(p));
  return { seconds, steps, untimed: untimed.length };
}

/** The ops less the cleanings the timeline doesn't hold: the variant it was placed from may have had none there (#388). */
function heldCleanings(ops: Map<string, Op>, timeline: Timeline): Map<string, Op> {
  const held = new Set(timeline.tasks.map((t) => t.node));
  const drop = new Set([...ops].flatMap(([p, o]) => (o.cleaning && !held.has(p) ? [p] : [])));
  if (!drop.size) return ops;
  return new Map(
    [...ops]
      .filter(([p]) => !drop.has(p))
      .map(([p, o]): [string, Op] => [
        p,
        { ...o, preds: o.preds.filter((e) => !drop.has(e.op)), succs: o.succs.filter((e) => !drop.has(e.op)) },
      ]),
  );
}

/**
 * Checks a timeline (e.g. one shifted or edited by hand) against the hard constraints.
 * @experimental
 */
export function validateTimeline(
  exp: Expansion,
  lib: Library,
  timeline: Timeline,
  opts: ScheduleOptions = {},
): string[] {
  const stateful = statefulLanes(opts);
  const built = buildOps(exp, lib, opts, stateful, []);
  const kept = heldCleanings(addCleanings(keptAhead(built.ops, storedBy(timeline)), opts, stateful), timeline);
  const ops = heldStorageSteps(kept, timeline, lib);
  const { pools } = built;
  const forced = new Map<string, number>();
  buildGroups(ops, forced, pools);
  return validate(ops, placedOf(ops, timeline, stateful, pools), forced, stateful, windowsOf(opts.available));
}

/** The steps whose output the timeline stores. */
const storedBy = (timeline: Timeline): Set<string> =>
  new Set(timeline.tasks.flatMap((t) => (t.stored === undefined ? [] : [t.node])));

/** One step's output waiting in a vessel, from the step's end until the last taker starts. */
interface Held {
  readonly by: string;
  readonly slot: string;
  readonly start: number;
  readonly end: number;
  readonly need: Need;
}

/**
 * The vessels holding food between steps: a consumer that uses the recipe slot its one predecessor in that
 * slot used takes the food from there. Two predecessors in one slot are left alone: they fill one vessel,
 * and which of them holds it between them isn't written. Steps not in `at` yet hold nothing.
 */
function heldIn(ops: Map<string, Op>, at: ReadonlyMap<string, Placed>): Held[] {
  const held = new Map<string, Held>();
  for (const consumer of ops.values()) {
    const taker = at.get(consumer.x.path);
    if (!taker) continue;
    for (const { slot, units } of consumer.needs) {
      const from = [...new Set(consumer.preds.map((e) => e.op))].filter((by) =>
        must(ops, by).needs.some((w) => w.slot === slot),
      );
      const [by, ...others] = from;
      const source = by === undefined || others.length ? undefined : at.get(by);
      if (by === undefined || !source) continue;
      const need = source.needs.find((n) => n.vessels?.has(slot));
      if (!need) continue;
      const key = `${by} ${slot}`;
      const end = Math.max(held.get(key)?.end ?? source.end, taker.start);
      const kept = Math.min(units, must(need.vessels!, slot));
      const { lane, capacity } = need;
      held.set(key, { by, slot, start: source.end, end, need: { lane, capacity, units: kept } });
    }
  }
  return [...held.values()].filter((h) => h.end > h.start);
}

/** Each output that waits in a vessel while the steps and the other waits need every item of its type. */
function vesselProblems(ops: Map<string, Op>, placed: readonly Placed[], at: ReadonlyMap<string, Placed>): string[] {
  const taken = [...placed];
  return heldIn(ops, at)
    .sort((a, b) => a.start - b.start || cmpStr(a.by, b.by))
    .flatMap(({ by, start, end, need }) => {
      const span = { path: by, start, end, load: 0, needs: [need], heat: [] };
      if (free(taken, start, end, span)) {
        taken.push(span);
        return [];
      }
      return [`${by}: its output waits ${fmt(end - start)} in a ${need.lane} that another step needs`];
    });
}

const isTransition = (node: string) => node.startsWith("move@") || node.startsWith("wash@");

/** The station a move or wash task works at, from its node name (`move@stove`, `wash@sink#2`). */
const taskStation = (node: string): string | undefined => {
  const prefix = node.startsWith("move@") ? "move@" : node.startsWith("wash@") ? "wash@" : undefined;
  return prefix === undefined ? undefined : node.slice(prefix.length).split("#")[0];
};

/** A timeline's tasks as the scheduler's `Placed`, with each stateful need bound as the task's resources say. */
function placedOf(ops: Map<string, Op>, timeline: Timeline, stateful: StatefulLanes, pools: Pools): Placed[] {
  const bound: Placed[] = [];
  return timeline.tasks.flatMap((t): Placed[] => {
    const op = ops.get(t.node);
    // An inferred preheat sets each stateful resource it names, with the item to itself; a move or wash sets no heat.
    const heat: Heat[] = isTransition(t.node)
      ? []
      : t.inferred
        ? Object.entries(t.settings ?? {}).flatMap(([r, state]): Heat[] => {
            const lane = [...stateful.keys()].find((l) => r === l || r.startsWith(`${l} `));
            if (!lane) return [];
            const item = itemOf(lane, [r]);
            return [
              {
                lane,
                item,
                state,
                sets: true,
                units: holdsOf(stateful, lane, item),
                lead: stateful.get(lane)!.preheat.typ,
              },
            ];
          })
        : (op?.heat ?? []).map((h) => {
            const item = itemOf(h.lane, t.resources);
            return {
              lane: h.lane,
              item,
              state: h.state,
              sets: h.sets,
              units: h.exclusive ? holdsOf(stateful, h.lane, item) : h.units,
              lead: h.lead,
            };
          });
    // A slot is served by the types the task's resources name.
    const wants = (op?.needs ?? []).map((w) => {
      const named = w.lanes.filter((l) => t.resources.includes(l));
      return named.length ? { ...w, lanes: named } : w;
    });
    const needs = overbooked(bound, t.start, t.end, wants, pools);
    const own = {
      path: t.node,
      start: t.start,
      end: t.end,
      load: t.load,
      needs,
      heat,
      station: taskStation(t.node) ?? op?.station,
      tethered: op?.tethered,
      raw: op?.raw,
    };
    bound.push(own);
    return [own, ...(op ? additionsOf(op, t.start, t.end) : [])];
  });
}

/**
 * The timeline re-placed from `progress.now`. Done and running steps keep their times. Other steps,
 * including inferred preheats, keep their durations and start no earlier than now or their planned start.
 * Each waits for its inputs, the required state on each item and a free cook and equipment.
 * Replanning reports steps outside the kitchen's availability windows and broken control edges in
 * `issues` without re-solving those constraints.
 * @experimental
 */
export function replan(
  exp: Expansion,
  lib: Library,
  timeline: Timeline,
  progress: Progress,
  opts: ScheduleOptions = {},
): Timeline {
  const stateful = statefulLanes(opts);
  const built = buildOps(exp, lib, opts, stateful, []);
  const kept = heldCleanings(addCleanings(keptAhead(built.ops, storedBy(timeline)), opts, stateful), timeline);
  const ops = heldStorageSteps(kept, timeline, lib);
  const { pools } = built;
  const move = moveTime(opts.stations);
  const wash = washTime(opts.stations);
  const windows = windowsOf(opts.available);
  const forced = new Map<string, number>();
  buildGroups(ops, forced, pools);
  const planned = new Map(timeline.tasks.map((t) => [t.node, t] as const));
  const bound = placedOf(ops, timeline, stateful, pools);
  const shapes = new Map(bound.map((p) => [p.path, p] as const));
  const heat = heatWaits(bound, stateful);
  const waitsFor = (node: string) => {
    const preds = ops.get(node)?.preds.filter((e) => planned.has(e.op)) ?? [];
    return [...preds, ...(heat.get(node) ?? [])];
  };
  const placed = new Map<string, Placed>();
  const fix = (node: string, start: number, end: number) => {
    const shape = shapes.get(node);
    if (shape === undefined) return;
    placed.set(node, { ...shape, start, end });
    const op = ops.get(node);
    for (const slice of op ? additionsOf(op, start, end) : []) placed.set(slice.path, slice);
  };
  for (const d of progress.done) if (!isTransition(d.node)) fix(d.node, d.start, d.end);
  for (const r of progress.running) {
    if (isTransition(r.node)) continue;
    const t = planned.get(r.node);
    // A running step keeps its start and lasts its planned length, unless `now` is already past that.
    if (t !== undefined && !placed.has(r.node))
      fix(r.node, r.start, Math.max(progress.now, r.start + (t.end - t.start)));
  }
  // In a pipeline the second step's last item waits for the first step's, so a late first step holds the second.
  for (const r of progress.running) {
    const t = planned.get(r.node);
    const at = placed.get(r.node);
    for (const edge of ops.get(r.node)?.preds ?? []) {
      const from = placed.get(edge.op);
      if (edge.pipelined === undefined || t === undefined || at === undefined || from === undefined) continue;
      fix(r.node, at.start, Math.max(at.end, from.end + (t.end - t.start) - edge.pipelined));
    }
  }
  const gapTask = (t: Task): GapTask => {
    const op = ops.get(t.node);
    return {
      path: t.node,
      start: t.start,
      end: t.end,
      load: t.load,
      station: taskStation(t.node) ?? op?.station,
      raw: op?.raw,
    };
  };
  const tight = (a: Task, b: Task): boolean => closeAtStations(gapTask(a), gapTask(b), move, wash);
  const earliest = (t: Task, from: number) => {
    const dur = t.end - t.start;
    const op = ops.get(t.node);
    const after = Math.max(
      from,
      t.start,
      ...waitsFor(t.node).flatMap((edge) => {
        const at = placed.get(edge.op);
        if (at === undefined) return [];
        if ("at" in edge) return [at[edge.at]];
        return [at.end - (op ? lagOf(edge, op, dur).first : 0)];
      }),
    );
    // Steps the plan already leaves closer than the gap they need (a no-wait group, a control edge) stay that close.
    const close = new Set(timeline.tasks.filter((x) => tight(x, t)).map((x) => x.node));
    return firstFree([...placed.values()], after, dur, must(shapes, t.node), op, stateful, move, wash, close);
  };
  const pending = timeline.tasks
    .filter((t) => !placed.has(t.node) && !isTransition(t.node))
    .sort((a, b) => a.start - b.start || cmpStr(a.node, b.node));
  while (pending.length) {
    // A bake can set the state for a second rack whose food enters it partway through. If each
    // waits on the other, place the food first, no earlier than the bake's first available start.
    const t =
      pending.find((x) => waitsFor(x.node).every((e) => placed.has(e.op))) ??
      pending.find((x) => waitsFor(x.node).every((e) => placed.has(e.op) || ("at" in e && e.at === "start")));
    if (t === undefined) throw new Error("replan: the timeline's steps don't come in order");
    const setters = (heat.get(t.node) ?? []).filter((e) => !placed.has(e.op));
    const from = Math.max(progress.now, ...setters.map((e) => earliest(must(planned, e.op), progress.now)));
    const start = earliest(t, from);
    fix(t.node, start, start + (t.end - t.start));
    pending.splice(pending.indexOf(t), 1);
  }
  const steps = [
    ...timeline.tasks.flatMap((t) => {
      const p = placed.get(t.node);
      return p === undefined ? [] : [p];
    }),
    ...[...placed.values()].filter((p) => p.addition),
  ];
  const moves = movesFor(steps, move, windows).filter((m) => m.start >= progress.now);
  const washes = washesFor([...steps, ...moves], wash, move, windows).filter((w) => w.start >= progress.now);
  const seen = new Set([...progress.done, ...progress.running].map((p) => p.node));
  // A move or wash the cook has already started isn't added again.
  const transitions = plannedNames([...moves, ...washes], steps, timeline).filter((p) => !seen.has(p.path));
  const all = [...steps, ...transitions];
  const added = additionsByTask(all);
  const ends = new Map(all.map((p) => [p.path, p.end] as const));
  const issues = validate(ops, all, forced, stateful, windows).map((issue) => {
    const late = /^(.*): ends after serving$/.exec(issue);
    const node = late?.[1];
    const end = node === undefined ? undefined : ends.get(node);
    const at = node === undefined ? undefined : ops.get(node)?.deadline?.at;
    return node === undefined || end === undefined || at === undefined
      ? issue
      : `${node}: ends ${fmt(end - at)} after serving`;
  });
  const tasks = all
    .flatMap((p): Task[] => {
      if (isTransition(p.path)) {
        return p.inferred === undefined
          ? []
          : [
              {
                node: p.path,
                start: p.start,
                end: p.end,
                load: p.load,
                resources: p.load > 0 ? ["cook"] : [],
                range: p.inferred.range,
                inferred: true,
              },
            ];
      }
      const t = planned.get(p.path);
      if (t === undefined) return [];
      // A check stays the same distance from the step's start.
      const moved = p.start - t.start;
      const polls = t.polls === undefined ? undefined : t.polls.map((at) => at + moved);
      const additions = added.get(p.path);
      return [
        {
          ...t,
          start: p.start,
          end: p.end,
          ...(polls !== undefined ? { polls } : {}),
          ...(additions !== undefined ? { additions } : {}),
        },
      ];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end || cmpStr(a.node, b.node));
  return {
    mode: timeline.mode,
    tasks,
    goals: measure(ops, all),
    issues: [...new Set(issues)],
    ...(timeline.lexicon !== undefined ? { lexicon: timeline.lexicon } : {}),
  };
}

/**
 * A replan's moves and washes under the names the plan gave them: the same task at the same station before the
 * same hands-on step keeps its name, and one the plan didn't have takes a number the plan didn't use.
 */
function plannedNames(transitions: readonly Placed[], steps: readonly Placed[], timeline: Timeline): Placed[] {
  const inferred = new Set(timeline.tasks.filter((t) => t.inferred).map((t) => t.node));
  const handsOn = (tasks: readonly TimedStep[]) =>
    tasks
      .filter((t) => t.load > 0 && t.end > t.start && !inferred.has(t.path))
      .sort((a, b) => a.start - b.start || cmpStr(a.path, b.path));
  const kind = (path: string) => path.replace(/#\d+$/, "");
  const key = (t: TimedStep, after: readonly TimedStep[]) =>
    `${kind(t.path)} ${after.find((s) => s.start >= t.end)?.path ?? ""}`;
  const planned = timeline.tasks.map((t) => ({ path: t.node, start: t.start, end: t.end, load: t.load }));
  const plannedSteps = handsOn(planned);
  const names = new Map<string, string[]>();
  for (const t of planned.filter((p) => isTransition(p.path))) {
    const k = key(t, plannedSteps);
    names.set(k, [...(names.get(k) ?? []), t.path]);
  }
  const used = new Set(planned.map((t) => t.path));
  const now = handsOn(steps.filter((s) => !s.addition));
  return transitions.map((t) => {
    const name = names.get(key(t, now))?.shift();
    if (name !== undefined) return { ...t, path: name };
    const base = kind(t.path);
    let path = base;
    for (let n = 2; used.has(path); n++) path = `${base}#${n}`;
    used.add(path);
    return { ...t, path };
  });
}

/** What naming a move or wash reads of a task. */
type TimedStep = Pick<Placed, "path" | "start" | "end" | "load">;

interface HeatWait {
  readonly op: string;
  readonly at: "start" | "end";
}

/**
 * Each change of state waits for the previous run to finish on that item. A preheat takes the
 * whole item until it ends. A bake that sets the state can share spare racks from its start.
 */
function heatWaits(bound: readonly Placed[], stateful: StatefulLanes): Map<string, HeatWait[]> {
  const waits = new Map<string, HeatWait[]>();
  for (const [lane, { items }] of stateful) {
    items.forEach((holds, item) => {
      let previous: readonly Slice[] = [];
      for (const run of heatRuns(slicesOf(bound, lane, item))) {
        const head = run[0];
        for (const t of run) {
          const before = waits.get(t.path) ?? [];
          if (!t.sets && head.sets) {
            before.push({ op: head.path, at: head.units === holds ? "end" : "start" });
          } else {
            for (const prior of previous) before.push({ op: prior.path, at: "end" });
          }
          waits.set(t.path, before);
        }
        previous = run;
      }
    });
  }
  return waits;
}

/** The first time at or after `from` where the cook and the equipment have room for the whole task and its additions, with the gap from an earlier station or raw step. */
function firstFree(
  placed: readonly Placed[],
  from: number,
  dur: number,
  shape: Placed,
  op: Op | undefined,
  stateful: StatefulLanes,
  move: number,
  wash: number,
  close: ReadonlySet<string>,
): number {
  let start = from;
  for (;;) {
    const own = { ...shape, start, end: start + dur };
    const spans = [own, ...(op ? additionsOf(op, start, own.end) : [])];
    const blocked = spans.find((s, i) => {
      if (s.end <= s.start) return false;
      const taken = i ? [...placed, own] : placed;
      if (!free(taken, s.start, s.end, s)) return true;
      return s.heat.some(({ lane, item }) => {
        const over = taken.filter((x) => x.start < s.end && x.end > s.start);
        const slices = slicesOf([...over, s], lane, item);
        return itemProblems(slices, holdsOf(stateful, lane, item), lane, "overlap").length > 0;
      });
    });
    if (blocked) {
      const over = placed.filter((x) => x.start < blocked.end && x.end > blocked.start);
      if (over.length) {
        start += Math.min(...over.map((x) => x.end)) - blocked.start;
        continue;
      }
    }
    const self = shape.path;
    const gapSpans = [
      {
        path: shape.path,
        load: shape.load,
        start,
        end: start + dur,
        station: shape.station,
        raw: shape.raw,
        offset: 0,
      },
      ...(op
        ? additionsOf(op, start, start + dur).map((s) => ({
            path: s.path,
            addition: s.addition,
            load: s.load,
            start: s.start,
            end: s.end,
            station: s.station,
            raw: s.raw,
            offset: s.start - start,
          }))
        : []),
    ];
    const gaps =
      move > 0 || wash > 0
        ? gapSpans.flatMap((span) =>
            placed.flatMap((x) => {
              if (stepOfTask(x) === self || close.has(stepOfTask(x) ?? "") || !closeAtStations(x, span, move, wash))
                return [];
              const needed = gapNeeded(x, span, move, wash);
              return [{ x, offset: span.offset, needed }];
            }),
          )
        : [];
    if (gaps.length) {
      const next = Math.min(...gaps.map(({ x, offset, needed }) => x.end + needed - offset));
      if (next > start) {
        start = next;
        continue;
      }
    }
    return start;
  }
}

// ---- helpers ----

/** The entry at `key`, which the caller knows is there: a missing one is a bug. */
function must<T>(map: ReadonlyMap<string, T>, key: string): T {
  const value = map.get(key);
  if (value === undefined) throw new Error(`schedule: no entry for ${key}`);
  return value;
}

const num = (r: { readonly n: bigint; readonly d: bigint }) => Number(r.n) / Number(r.d);
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpNums = (a: readonly number[], b: readonly number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

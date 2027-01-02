import type { ItemBindings } from "./item-states.ts";
import { type Interjection } from "@honestonions/recipe-schema";
import {
  type TaskAction,
  type CookBatchBindings,
  type EquipmentRegistry,
  type ResolvedEquipment,
  type XNode,
} from "../core/index.ts";
import type { People, Person } from "./people.ts";
import { type StationData } from "./stations.ts";
import { type Limit, limitOfEntry } from "./storage.ts";

/** @experimental */
export type Mode = "jit" | "relaxed";

/**
 * A window gives `[start, end]` in seconds relative to the serving deadline. It ends at or before zero.
 * @experimental
 */
export type Window = readonly [number, number];

/**
 * The scheduler reads these fields from a Technique lexicon.
 * The `Lexicon` type in `@honestonions/techniques` provides them.
 * @experimental
 */
export interface PollingLexicon {
  readonly contentId: string;
  readonly techniques: ReadonlyMap<
    string,
    {
      readonly slug?: string;
      readonly polling?: { readonly every: string; readonly cost: string } | undefined;
      readonly never_unattended?: true | undefined;
      readonly attention?: "active" | "passive" | "intermittent" | undefined;
    }
  >;
}

/** @experimental */
export interface ScheduleOptions {
  /**
   * Explicit exclusive items. Check facts and holdUntil after placement.
   * With confirmed batchBindings, a row/unit use on an ordinary step also
   * reserves the item if its recipe slot is unique and fully assigned.
   * Without batchBindings the scheduler only checks these uses after placement.
   */
  readonly items?: ItemBindings;
  /**
   * Check the Cook's assignments against this same equipment snapshot and registry.
   * Each distinct row/unit occupies its item throughout the written operation.
   * To attach item facts or a hold, use the zero-based "row/unit" as its id in items.
   * An empty operations map still opts into reserving items on ordinary steps.
   * Reusing an item for another batch does not imply a duration or an extra task.
   */
  readonly batchBindings?: CookBatchBindings;
  readonly mode?: Mode;
  /**
   * The resolved kitchen lists available equipment. The registry determines which types can fill each slot.
   * Without this option, equipment does not constrain the schedule.
   */
  readonly equipment?: { readonly kitchen: ResolvedEquipment; readonly registry: EquipmentRegistry };
  /**
   * These windows specify when the cook is present. Each hands-on step must fit in one window.
   * A passive step can span a gap only if the cook can safely leave it unattended.
   */
  readonly available?: readonly Window[];
  /**
   * The Technique lexicon supplies polling defaults for intermittent steps.
   * Without a lexicon, the scheduler assigns these steps zero cook load.
   */
  readonly lexicon?: PollingLexicon;
  /**
   * Station data maps equipment to stations and sets times for moves and hand-washing.
   * It identifies raw Products for hand-washing and lists the Techniques that keep the cook at a station.
   */
  readonly stations?: StationData;
  /** Bind selected ops' place names to station ids and human service tasks to people by expanded path.
   * The planner still uses one cook lane. Individual windows are checked against that placement. */
  readonly service?: {
    readonly places?: ReadonlyMap<string, string>;
    readonly people?: People;
  };
  /**
   * Each output port has a serving time in whole seconds relative to the deadline.
   * Negative times mean earlier service. Omitted ports default to zero.
   */
  readonly serveBy?: Readonly<Record<string, number>>;
}

/** @experimental */
export type Task = TaskFields & TaskAction;

interface TaskFields {
  /** Expanded node path. */
  readonly node: string;
  /** The Cook's explicit service bindings. Check timeline issues for availability conflicts. */
  readonly assignment?: { readonly station?: string; readonly person?: string; readonly unavailable?: true };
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
  /** Freshness: wait divided by the quality allowance. The storage max still limits feasibility. */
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
  /** Storage tasks were appended to the placement without changing its dependencies. */
  readonly appendedStorage?: true;
  /** Original placement when longer storage limits or whole sub-recipes change the inferred cleanings. */
  readonly cleaningVariant?: "initial" | "kept" | "whole" | "kept-whole";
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

/** @experimental */
export const GRID = 300;

/** @experimental */
export const WINDOW = 1200;

/** The cook's 70% allowance per window, in percent-seconds.
 * @experimental
 */
export const WINDOW_ALLOWANCE = 70 * WINDOW;

/** @experimental */
export const RELAXED_STEP = 60;

/** @experimental */
export const RELAXED_REACH = 12 * 3600;

/** @experimental */
export const HOT_PAN_FRESHNESS = 10 * 60;

/** @experimental */
export const AS_MADE_MAX = limitOfEntry(undefined).max;

/** What an op needs of the kitchen for one recipe slot, before it is bound to types.
 * @experimental
 */
export interface Want {
  /** The slot's path. */
  readonly slot: string;
  /** The kitchen types that can serve it, the preferred first. */
  readonly lanes: readonly string[];
  /** Exclusive snapshot row/unit ids in this lane, including tracked ordinary uses and their washes. */
  readonly batchItems?: readonly string[];
  readonly units: number;
}

/** The recipe instance owning a step's equipment. Only the step path has separators.
 * Equipment names can contain a literal slash, even at the root.
 * @experimental
 */
export function slotScope(step: XNode) {
  const path = step.equipmentFrom ?? step.path;
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** Qualify a literal equipment name with the scope of its owning step.
 * @experimental
 */
export const slotPath = (step: XNode, name: string) => slotScope(step) + name;

/** Only recipe steps with the same equipment owner can share a slot. A generated
 * wash can have the same task id as a literal equipment name.
 * @experimental
 */
export const sharesSlotScope = (a: Op, b: Op) => !a.action && !b.action && slotScope(a.x) === slotScope(b.x);

/** The kitchen's items, per type: how many places each type has, and which types hold food between steps.
 * @experimental
 */
export interface Pools {
  readonly capacity: ReadonlyMap<string, number>;
  readonly vessels: ReadonlySet<string>;
}

/** Units taken of one kitchen type.
 * @experimental
 */
export interface Need {
  readonly lane: string;
  readonly capacity: number;
  readonly units: number;
  /** The recipe's vessel slots this need covers, by slot path, with each one's units. */
  readonly vessels?: ReadonlyMap<string, number>;
  /** Distinct physical items occupied within this lane's pooled capacity. */
  readonly batchItems?: readonly string[];
}

/** @experimental */
export interface Edge {
  readonly op: string;
  /** The producer's storage limit on the wait, in seconds; undefined if unlimited. */
  readonly max: number | undefined;
  /** A written storage limit still applies when making the whole recipe ahead ties these steps together. */
  readonly groupedMax?: number;
  /** The limit is imputed: no storage max was written for it. */
  readonly imputed?: boolean;
  /** An after-only dependency keeps the ordinary freshness allowance but draws no food for storage. */
  readonly orderOnly?: true;
  /** A food draw in the same cooking vessel. */
  readonly hotPan?: boolean;
  /** All timed additions from this producer, including those beside a start requirement. */
  readonly enters?: readonly Enter[];
  /** With timed additions, an ordinary draw or an explicit ordering constraint can also require the producer at the start. */
  readonly atStart?: "draw" | "after";
  /** The consumer's `in` entries specify the food states it requires at the start, such as `temp 65-70 [degF]`. */
  readonly requires?: readonly string[];
  /** When pipelining: seconds into the consumer when the producer's last item is needed ((n − 1) × cycle). */
  readonly pipelined?: number;
}

/** One input that interjects into an op.
 * @experimental
 */
export interface Enter {
  readonly from: string;
  readonly interject: Interjection;
}

/** Storage limit and serve-by time in seconds relative to T = 0.
 * @experimental
 */
export interface Deadline extends Limit {
  readonly at: number;
}

/** What an op needs of a stateful lane (an oven), as its slots say: the state (if named), whether it sets it, and how many places (racks).
 * @experimental
 */
export interface RawHeat {
  readonly lane: string;
  readonly state: string | undefined;
  readonly sets: boolean;
  /** A preheat: nothing else in the item while it heats. */
  readonly exclusive: boolean;
  readonly units: number;
}

/** @experimental */
export interface HeatNeed extends RawHeat {
  readonly state: string;
  /** Room to keep empty before the op when it starts a run of its state: the type's preheat, or the recipe's own preheat if longer. */
  readonly lead: number;
}

/** A heat need bound to one item of the lane.
 * @experimental
 */
export interface Heat {
  readonly lane: string;
  readonly item: number;
  readonly state: string;
  readonly sets: boolean;
  readonly units: number;
  readonly lead: number;
}

/** A control edge from an op: start when the other op starts (+offset), or finish together with it.
 * @experimental
 */
export interface Control {
  readonly kind: "start-when" | "finish-together";
  /** The path of the op this edge names. */
  readonly op: string;
  /** start-when only: seconds after that op starts. */
  readonly offset: number;
}

/** A stateful lane: each item's holds, and the type's preheat duration.
 * @experimental
 */
export interface Stateful {
  readonly items: readonly number[];
  readonly preheat: { readonly min: number; readonly typ: number; readonly max: number | undefined };
}

/** @experimental */
export type StatefulLanes = ReadonlyMap<string, Stateful>;

/** An intermittent op's polls: the seconds each check costs, and how many there are.
 * @experimental
 */
export interface Poll {
  readonly cost: number;
  readonly count: number;
}

/** @experimental */
export interface Op {
  readonly x: XNode;
  /** The human performer explicitly selected for this service step. */
  readonly person?: Person;
  dur: number;
  range: { readonly min: number; readonly max: number | undefined };
  load: number;
  readonly poll: Poll | undefined;
  /** The attention came from the lexicon, not the step. */
  readonly defaulted?: true;
  readonly needs: readonly Want[];
  /** A checked batch assignment, independent of any tracked ordinary spares. */
  readonly hasBatch?: true;
  /** Places occupied by each assigned item when only some vessels supply a portion. */
  readonly itemUnits?: ReadonlyMap<string, number>;
  /** Ordinary slots assigned by the scheduler to keep their washes on the same item. */
  readonly cleaningSpares?: ReadonlySet<string>;
  heat: readonly HeatNeed[];
  /** Safe to leave while the cook is away (see `leaveSafe()`). */
  readonly safe: boolean;
  /** Keep each addition's input and producers even when an earlier
   * draw or ordering dependency also requires the food at the start. */
  readonly enters: readonly (Enter & { readonly index: number; readonly producers: readonly string[] })[];
  /** Task IDs that this op's internal addition slices must leave free. */
  reservedTaskIds?: ReadonlySet<string>;
  readonly preds: Edge[];
  readonly succs: Edge[];
  control: Control[];
  /** Set when the op makes a root output: that output's storage limit and serve-by time. */
  deadline?: Deadline;
  /** The scheduler records the longest limit among eligible storage conditions only if it exceeds the as-made limit. */
  ahead?: Limit;
  /** The output's edges and deadline use the longer limit in `ahead`. */
  stored?: true;
  /** A cleaning or storage step that participates in placement like a recipe op. */
  readonly action?: TaskAction & { readonly kind: "clean" | "storage" };
  /** Task an appended storage step follows when moved, or null for serving. */
  readonly appendedTo?: string | null;
  /** The station where this step takes place, when one can be determined. */
  readonly station?: string | undefined;
  /**
   * The Technique keeps the cook at this station. Overlapping steps that need the cook must share this station.
   * If the station is unknown, the cook cannot work on another step at the same time.
   */
  readonly tethered?: true | undefined;
  /** The scheduler checks for hand-washing time because the step handles a raw Product directly. */
  readonly raw?: true | undefined;
}

/** @experimental */
export interface Placed {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly load: number;
  readonly needs: readonly Need[];
  readonly heat: readonly Heat[];
  /** Work added after placement has no op to supply its action and range. */
  readonly action?: TaskAction & {
    readonly kind: "preheat" | "move" | "wash" | "storage";
    readonly range: Task["range"];
  };
  /** A vessel kept for a waiting output, while placing: not a task. */
  readonly hold?: true;
  /** An addition to another task: a slice of the cook inside it. */
  readonly addition?: { readonly to: string; readonly from: string; readonly at: number; readonly cost: number };
  /** The station where the task takes place, if known. */
  readonly station?: string | undefined;
  /**
   * The Technique keeps the cook at this station. Overlapping steps that need the cook must share this station.
   * If the station is unknown, the cook cannot work on another step at the same time.
   */
  readonly tethered?: true | undefined;
  /** The scheduler checks for hand-washing time because the step handles a raw Product directly. */
  readonly raw?: true | undefined;
}

/** @experimental */
export const rangeOf = (r: { readonly min: number; readonly max: number | undefined }): Task["range"] =>
  r.max === undefined ? { min: r.min } : { min: r.min, max: r.max };

/** A stateful item's lane name: the type, numbered when the kitchen has several ("oven 2").
 * @experimental
 */
export const resourceOf = (h: { readonly lane: string; readonly item: number }, stateful: StatefulLanes) =>
  (stateful.get(h.lane)?.items.length ?? 1) > 1 ? `${h.lane} ${h.item + 1}` : h.lane;

/** Equipment lanes occupied by a task, including the cook when the step needs attention.
 * @experimental
 */
export function resourcesOf(p: Placed, stateful: StatefulLanes): string[] {
  return [
    ...(p.load > 0 ? ["cook"] : []),
    ...new Set([...p.needs.map((n) => n.lane), ...p.heat.map((h) => resourceOf(h, stateful))]),
  ];
}

/** Which item of `lane` a task's resources name (the first, if none).
 * @experimental
 */
export function itemOf(lane: string, resources: readonly string[]): number {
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

/** Whether the event at an operation's ID performs its required action.
 * @experimental
 */
export function matchesOp(task: Task | undefined, op: Op): boolean {
  const action = op.action;
  if (!action) return task?.kind === "step";
  if (action.kind === "clean") return task?.kind === "clean" && task.target === action.target;
  return task?.kind === "storage" && task.source === action.source && task.phase === action.phase;
}

/** The first unused event ID, numbering repeated tasks from two.
 * @experimental
 */
export function unusedTaskId(base: string, used: Pick<ReadonlySet<string>, "has">): string {
  let path = base;
  for (let n = 2; used.has(path); n++) path = `${base}#${n}`;
  return path;
}

/** The entry at `key`, which the caller knows is there: a missing one is a bug.
 * @experimental
 */
export function must<T>(map: ReadonlyMap<string, T>, key: string): T {
  const value = map.get(key);
  if (value === undefined) throw new Error(`schedule: no entry for ${key}`);
  return value;
}

/** @experimental */
export const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** @experimental */
export const cmpNums = (a: readonly number[], b: readonly number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
};

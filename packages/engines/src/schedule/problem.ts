import type { StorageEntry } from "@honestonions/recipe-schema";
import type { Expansion, Library } from "../core/index.ts";
import { windowsOf } from "./availability.ts";
import { additionsOf, lagOf } from "./interjections.ts";
import {
  cmpStr,
  matchesOp,
  must,
  rangeOf,
  compareGoals,
  type Goals,
  type Mode,
  type Need,
  type Op,
  type Placed,
  type Pools,
  type ScheduleOptions,
  type StatefulLanes,
  type Task,
  type Timeline,
  type Window,
} from "./model.ts";
import {
  addCleanings,
  linkCleaning,
  buildOps,
  freshnessMax,
  statefulLanes,
  storageFor,
  storageWork,
  summaryIssues,
} from "./operations.ts";
import { assignmentOf } from "./people.ts";
import { buildGroups, movesFor, place, preheats, tryBuildGroups, washesFor } from "./placement.ts";
import { moveTime, washTime } from "./stations.ts";
import { limitOfEntry } from "./storage.ts";
import {
  keptAhead,
  wholeAhead,
  replayStorageSteps,
  tasksStored,
  storageSteps,
  storagePlan,
  limitedBy,
  withStorageSteps,
} from "./storage-plan.ts";
import { allowedWait, measure, storedBy, validate, vesselProblems } from "./validation.ts";

// An expanded step can end in "+1", and a saved event can have any ID.
// Reserve them before generating slices, including when a task is missing.
function reserveTaskIds(ops: ReadonlyMap<string, Op>, tasks: readonly Task[] = []) {
  let ids: Set<string> | undefined;
  for (const op of ops.values()) {
    if (!op.enters.length) continue;
    ids ??= new Set([...ops.keys(), ...tasks.map((t) => t.node)]);
    op.reservedTaskIds = ids;
  }
}

/** Resolve the inputs shared by placement and problem export.
 * @experimental
 */
export function prepareSchedule(exp: Expansion, lib: Library, opts: ScheduleOptions) {
  const issues: string[] = [];
  const stateful = statefulLanes(opts);
  const built = buildOps(exp, lib, opts, stateful, issues);
  reserveTaskIds(built.ops);
  issues.push(...built.serviceIssues, ...built.batchIssues, ...summaryIssues(built));
  return {
    mode: opts.mode ?? "jit",
    windows: windowsOf(opts.available),
    move: moveTime(opts.stations),
    wash: washTime(opts.stations),
    stateful,
    issues,
    serviceIssues: built.serviceIssues,
    batchIssues: built.batchIssues,
    ops: built.ops,
    pools: built.pools,
  };
}

// JSON would turn Infinity into null, losing the kitchen's explicit unlimited capacity.
const capacity = (n: number) => (n === Infinity ? "unlimited" : n);

/** Return the initial scheduling constraints as JSON-ready data, before placement or storage choices.
 * @experimental
 */
export function scheduleProblem(exp: Expansion, lib: Library, opts: ScheduleOptions = {}) {
  const { mode, windows, move, wash, stateful, issues, ops: raw, pools } = prepareSchedule(exp, lib, opts);
  if (opts.items?.size || [...raw.values()].some((op) => op.needs.some((n) => n.batchItems)))
    issues.push("explicit item bindings require validation after placement");
  const ops = addCleanings(raw, opts, stateful);
  const forced = new Map<string, number>();
  const groups = tryBuildGroups(ops, forced, pools);
  const forcedWaitsAvailable = !("unplaced" in groups);
  if (!forcedWaitsAvailable) issues.push(`${groups.unplaced}: grouping found no placement, forced waits unavailable`);
  const resources = [...pools.capacity.keys()].sort(cmpStr).map((lane) => {
    const heat = stateful.get(lane);
    return {
      lane,
      capacity: capacity(must(pools.capacity, lane)),
      vessel: pools.vessels.has(lane),
      ...(heat && { items: heat.items.map(capacity), preheat: heat.preheat }),
    };
  });
  const transition = (node: string, entry: StorageEntry, which: "enter" | "exit") => {
    const step = storageWork(node, entry, which, opts.lexicon, issues);
    if (step) return { duration: step.dur, load: step.load, safe: step.safe, poll: step.poll };
  };
  const tasks = [...ops.keys()].sort(cmpStr).map((node) => {
    const op = must(ops, node);
    return {
      node,
      duration: op.dur,
      range: rangeOf(op.range),
      load: op.load,
      safe: op.safe,
      poll: op.poll,
      needs: op.needs,
      heat: op.heat,
      station: op.station,
      ...assignmentOf(op),
      ...(op.person ? { personWindows: op.person.windows } : {}),
      tethered: op.tethered,
      raw: op.raw,
      cleaning: op.action?.kind === "clean" ? true : undefined,
      additions: additionsOf(op, 0, op.dur).map((p) => ({ ...p.addition, load: p.load })),
      successors: op.succs.map((edge) => {
        const consumer = must(ops, edge.op);
        return {
          ...edge,
          lag: lagOf(edge, consumer, consumer.dur),
          allowedWait: forcedWaitsAvailable || edge.max === undefined ? allowedWait(node, edge, forced) : "unavailable",
          freshnessMax: freshnessMax(op, edge),
        };
      }),
      control: op.control,
      deadline: op.deadline,
      ahead: op.ahead,
      storage: storageFor(op.x, lib)?.map((entry) => ({
        condition: entry.condition,
        ...limitOfEntry(entry),
        enter: transition(node, entry, "enter"),
        exit: transition(node, entry, "exit"),
      })),
    };
  });
  return {
    root: exp.root,
    forcedWaitsAvailable,
    mode,
    windows,
    move,
    wash,
    cook: 100,
    resources,
    tasks,
    lexicon: opts.lexicon?.contentId,
    issues: [...exp.issues, ...(opts.equipment?.kitchen.issues ?? []), ...new Set(issues)],
    warnings: exp.warnings,
  };
}

type Prepared = ReturnType<typeof prepareSchedule>;

type Variant = NonNullable<Timeline["cleaningVariant"]>;

// Cleaning depends on the no-wait groups, which can change both when storage
// limits are extended and when a whole sub-recipe is made ahead.
function placementVariants({ ops, stateful }: Prepared, lib: Library, opts: ScheduleOptions) {
  const ahead = new Set([...ops.keys()].filter((p) => must(ops, p).ahead !== undefined));
  const stored = new Set([...ops.keys()].filter((p) => storageFor(must(ops, p).x, lib)?.some((e) => e.condition)));
  const variants = new Map<Variant, () => Map<string, Op>>();
  const register = (name: Variant, raw: () => Map<string, Op>) => {
    let cleaned: Map<string, Op> | undefined;
    variants.set(name, () => (cleaned ??= addCleanings(raw(), opts, stateful)));
  };
  const kept = () => keptAhead(ops, ahead);
  register("initial", () => ops);
  if (ahead.size) register("kept", kept);
  if (stored.size) {
    register("whole", () => wholeAhead(ops, stored));
    if (ahead.size) register("kept-whole", () => wholeAhead(kept(), stored));
  }
  return variants;
}

const cleanings = (ops: Map<string, Op>) => [...ops.values()].filter((op) => op.action?.kind === "clean");

// Only record the selection if some variant changes a cleaning's name or either adjacent use.
function differentCleanings(variants: ReturnType<typeof placementVariants>): boolean {
  if (variants.size < 2) return false;
  let first: string | undefined;
  for (const build of variants.values()) {
    const edges = JSON.stringify(cleanings(build()).map(({ x, preds, succs }) => [x.path, preds, succs]));
    first ??= edges;
    if (edges !== first) return true;
  }
  return false;
}

/** Pick the variant with the fewest broken constraints, including its inferred cleanings.
 * @experimental
 */
function choosePlacement(prepared: Prepared, lib: Library, opts: ScheduleOptions) {
  const { mode, windows, stateful, pools, move, wash } = prepared;
  const search = (ops: Map<string, Op>) => searchPlacements(ops, pools, mode, windows, stateful, move, wash);
  const variants = placementVariants(prepared, lib, opts);
  let selected: Variant = "initial";
  let ops = must(variants, selected)();
  let best = search(ops);
  const kept = best.broken > 0 && variants.get("kept")?.();
  if (kept) {
    const other = search(kept);
    if (other.broken < best.broken) [selected, ops, best] = ["kept", kept, other];
  }
  // Still broken: make the sub-recipe whole in an earlier window.
  const name = selected === "kept" ? "kept-whole" : "whole";
  const whole = best.broken > 0 && variants.get(name)?.();
  if (whole) {
    const third = search(whole);
    if (third.broken < best.broken) [selected, ops, best] = [name, whole, third];
  }
  const cleaningVariant = opts.equipment && differentCleanings(variants) ? selected : undefined;
  return { ops, best, search, cleaningVariant };
}

/** The selected placement including any steps needed to put the food in storage.
 * @experimental
 */
export function placeSchedule(prepared: Prepared, lib: Library, opts: ScheduleOptions) {
  const { windows, stateful, move, wash } = prepared;
  const issues: string[] = [];
  const { ops, best, search, cleaningVariant } = choosePlacement(prepared, lib, opts);
  const withTransitions = (steps: readonly Placed[]) => {
    const moves = movesFor(steps, move, windows);
    const washes = washesFor([...steps, ...moves], wash, move, windows);
    return [...steps, ...preheats(steps, stateful), ...moves, ...washes];
  };
  let { goals, forced } = best;
  let placed = withTransitions(best.placed);
  // `placedOps` is what `placed` was placed from: `ops`, plus the storage steps once they are placed too.
  let placedOps = ops;
  const planFor = (steps: readonly Placed[]) =>
    storagePlan(tasksStored(ops, steps, lib), ops, new Map(steps.map((p) => [p.path, p])), lib);
  const plan = planFor(placed);
  const fallback = storageSteps(plan, ops, placed, lib, windows, opts.lexicon);
  const withFallback = [...placed, ...fallback.steps];
  // One edge cannot route its early additions through the producer and its later ones
  // through the exit. Keep the first placement and append the exit at the stored draw.
  if (plan.size && ![...plan.values()].some((p) => p.before !== undefined && p.direct.has(p.before))) {
    const chosen = new Map([...plan].map(([path, p]) => [path, p.condition]));
    const stepIssues: string[] = [];
    const stepped = withStorageSteps(limitedBy(ops, chosen, lib), plan, lib, opts.lexicon, stepIssues);
    const tried = search(stepped);
    const all = withTransitions(tried.placed);
    // Replaying the second placement must recover the same storage dependencies.
    const replay = planFor(all);
    const holds =
      replay.size === plan.size &&
      [...plan].every(([path, p]) => {
        const next = replay.get(path);
        return (
          next?.condition === p.condition &&
          next.before === p.before &&
          next.serveDirect === p.serveDirect &&
          next.direct.size === p.direct.size &&
          [...p.direct].every((draw) => next.direct.has(draw))
        );
      });
    // What appending the steps to the first placement would report.
    const before = validate(ops, withFallback, forced, stateful, windows).length + fallback.windowIssues.length;
    if (holds && validate(stepped, all, tried.forced, stateful, windows).length <= before) {
      issues.push(...stepIssues);
      [goals, forced, placed, placedOps] = [tried.goals, tried.forced, all, stepped];
    }
  }
  return { ops, placed, placedOps, goals, forced, cleaningVariant, fallback, withFallback, issues };
}

// Older schedules have no variant. Recover the original service bindings for the
// placement search only. The caller's new bindings still govern the actual replay.
function savedBindings(prepared: Prepared, timeline: Timeline, opts: ScheduleOptions) {
  const places = new Map(opts.service?.places);
  const assigned = new Map(opts.service?.people?.assigned);
  for (const { node, assignment, kind } of timeline.tasks) {
    if (kind !== "step") continue;
    const step = prepared.ops.get(node)?.x.node;
    if (step?.kind !== "op") continue;
    if (step.place) {
      if (assignment?.station) places.set(step.place, assignment.station);
      else places.delete(step.place);
    }
    if (assignment?.person) assigned.set(node, assignment.person);
    else assigned.delete(node);
  }
  const people = opts.service?.people;
  return { ...opts, mode: timeline.mode, service: { places, ...(people && { people: { ...people, assigned } }) } };
}

function plannedCleanings(exp: Expansion, prepared: Prepared, lib: Library, timeline: Timeline, opts: ScheduleOptions) {
  if (!opts.equipment) return { steps: [], cleaningVariant: undefined };
  const variants = placementVariants(prepared, lib, opts);
  // Only accept a variant this recipe can generate. The saved value never supplies
  // edges or task names, and a missing cleaning must remain a prerequisite.
  const { cleaningVariant } = timeline;
  const recorded = cleaningVariant ? variants.get(cleaningVariant)?.() : undefined;
  // An edited name that no variant generates says nothing about the saved placement.
  const matchesCleaning = (task: Task, ops: Map<string, Op>) => {
    const op = ops.get(task.node);
    return op?.action?.kind === "clean" && matchesOp(task, op);
  };
  const held = timeline.tasks.filter(
    (t) =>
      t.kind === "clean" &&
      ((recorded && matchesCleaning(t, recorded)) ||
        [...variants.values()].some((build) => matchesCleaning(t, build()))),
  );
  const matches = (ops: Map<string, Op>) => held.every((t) => matchesCleaning(t, ops));
  if (recorded && matches(recorded)) return { steps: cleanings(recorded), cleaningVariant };
  if (!differentCleanings(variants))
    return { steps: cleanings(must(variants, "initial")()), cleaningVariant: undefined };

  // A surviving cleaning can rule out a variant even if the previous owner is
  // no longer on the roster. Never rule one out because a task was deleted.
  if (held.length) {
    const possible = new Map([...variants].filter(([, build]) => matches(build())));
    const [first] = possible;
    if (first && !differentCleanings(possible)) return { steps: cleanings(first[1]()), cleaningVariant: first[0] };
  }
  const original =
    opts.service || timeline.tasks.some((t) => t.assignment)
      ? prepareSchedule(exp, lib, savedBindings(prepared, timeline, opts))
      : prepared;
  const selected = choosePlacement(original, lib, opts);
  return { steps: cleanings(selected.ops), cleaningVariant: selected.cleaningVariant };
}

/** Restore the cleaning dependencies of the selected placement. Keep the Cook's
 * actual storage choices and task times, including edits and progress.
 * @experimental
 */
export function timelineOps(
  exp: Expansion,
  lib: Library,
  timeline: Timeline,
  opts: ScheduleOptions,
  mode: "placement" | "prerequisites" = "placement",
) {
  const prepared = prepareSchedule(exp, lib, { ...opts, mode: timeline.mode });
  const chosen = storedBy(timeline.tasks);
  const kept = keptAhead(prepared.ops, chosen);
  const { steps, cleaningVariant } = plannedCleanings(exp, prepared, lib, timeline, opts);
  for (const clean of steps) linkCleaning(kept, clean);
  const replay = replayStorageSteps(kept, timeline, lib, opts.lexicon, mode);
  reserveTaskIds(replay.ops, timeline.tasks);
  const replayNeeds =
    mode === "placement" && opts.batchBindings ? recoverEquipment(prepared, lib, opts, timeline) : undefined;
  return { prepared, kept, chosen, cleaningVariant, replayNeeds, ...replay };
}

// Task.resources names each occupied type once. When a spare can use two
// named types, even knowing all fixed claims need not determine its choice.
// Recover the scheduler's allocation once, only for those ambiguous timelines.
// Use current bindings and keep the supplied times and any changed type choices.
function recoverEquipment(prepared: Prepared, lib: Library, opts: ScheduleOptions, timeline: Timeline) {
  if (![...prepared.ops.values()].some((op) => op.needs.some((w) => w.batchItems))) return;
  const ambiguous = new Map<string, Task>();
  for (const task of timeline.tasks) {
    const op = prepared.ops.get(task.node);
    if (op && matchesOp(task, op) && op.needs.some((w) => w.lanes.filter((l) => task.resources.includes(l)).length > 1))
      ambiguous.set(task.node, task);
  }
  if (!ambiguous.size) return;
  const recovered = new Map<string, readonly Need[]>();
  for (const { path, needs } of placeSchedule(prepared, lib, opts).placed) {
    const task = ambiguous.get(path);
    if (!task) continue;
    const lanes = must(prepared.ops, path).needs.flatMap((w) => w.lanes);
    const named = task.resources.filter((l) => lanes.includes(l));
    if (named.length === needs.length && needs.every((n) => named.includes(n.lane))) recovered.set(path, needs);
  }
  return recovered;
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

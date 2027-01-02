import { interjectionOffsets, nodeOfRef } from "../core/index.ts";
import { operationPorts } from "../core/scaling.ts";
import { fmt } from "./fmt.ts";
import { additionsOf } from "./interjections.ts";
import {
  type Window,
  GRID,
  WINDOW,
  WINDOW_ALLOWANCE,
  type Need,
  type Op,
  type Placed,
  slotPath,
  sharesSlotScope,
  must,
} from "./model.ts";

interface Span {
  readonly start: number;
  readonly end: number;
  readonly load: number;
}

/** Relaxed: every 20-minute window the new tasks touch stays at or under 70% of the cook.
 * @experimental
 */
export function headroom(placed: readonly Placed[], added: readonly Span[]): boolean {
  const loaded = added.filter((a) => a.load > 0 && a.end > a.start);
  if (!loaded.length) return true;
  const all: Span[] = [...placed.filter((p) => p.load > 0), ...loaded];
  const from = Math.floor((Math.min(...loaded.map((a) => a.start)) - WINDOW) / GRID) * GRID;
  const to = Math.max(...loaded.map((a) => a.end));
  for (let w = from; w < to; w += GRID) if (loadIn(all, w, w + WINDOW) > WINDOW_ALLOWANCE) return false;
  return true;
}

/** @experimental */
export const loadIn = (tasks: readonly Span[], a: number, b: number) =>
  tasks.reduce((s, t) => s + t.load * Math.max(0, Math.min(b, t.end) - Math.max(a, t.start)), 0);

/** The exact availability diagnostics that can be replaced when this task changes owner.
 * @experimental
 */
export function windowMessages(node: string) {
  return {
    active: `${node}: needs the cook, but runs outside the availability windows`,
    unattended: `${node}: can't be left unattended, but runs while the cook is away`,
    start: `${node}: starts while the cook is away`,
    end: `${node}: ends while the cook is away, and can't stretch to a window`,
  };
}

/**
 * The availability-window problem of one task, if any: at most one, in the order hands-on work, a step that can't be
 * left alone, its start, then its end. A task that takes no time isn't checked.

 * @experimental
 */
export function windowProblem(
  windows: readonly Window[],
  op: { readonly node: string; readonly load: number; readonly safe: boolean },
  at: { readonly start: number; readonly end: number },
): string[] {
  if (!windows.length || at.end <= at.start || inside(windows, at.start, at.end)) return [];
  const messages = windowMessages(op.node);
  if (op.load > 0) return [messages.active];
  if (!op.safe) return [messages.unattended];
  if (!present(windows, at.start)) return [messages.start];
  if (!present(windows, at.end)) return [messages.end];
  return [];
}

/** Moves and washes require hands. An inferred preheat has no op declaring it safe to leave.
 * @experimental
 */
export function inferredWindowProblems(windows: readonly Window[], node: string, at: Span): string[] {
  return windowProblem(windows, { node, load: at.load, safe: false }, at);
}

/** An unattended step still needs its owner present for each hands-on addition.
 * @experimental
 */
export function opWindowProblems(windows: readonly Window[], op: Op, at: Pick<Placed, "start" | "end">): string[] {
  const problems = windowProblem(windows, { node: op.x.path, load: op.load, safe: op.safe }, at);
  if (problems.length || !windows.length || !op.enters.length) return problems;
  return additionsOf(op, at.start, at.end).flatMap((slice) =>
    slice.load > 0 ? windowProblem(windows, { node: slice.path, load: slice.load, safe: false }, slice) : [],
  );
}

/** The windows sorted and merged: ones that overlap or touch count as one.
 * @experimental
 */
export function windowsOf(available: readonly Window[] | undefined): readonly Window[] {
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

/** Whether the whole span lies inside one window.
 * @experimental
 */
export const inside = (windows: readonly Window[], start: number, end: number): boolean =>
  windows.some(([from, to]) => from <= start && end <= to);

/**
 * How long the task takes at `start`: its typical duration when the cook is present throughout, or at its start and
 * end for a step that is safe to leave, else a safe passive step's stretch to the nearest window edge, up to its
 * range's max. Undefined when the windows don't allow the task there.

 * @experimental
 */
export function windowSpan(windows: readonly Window[], op: Op, start: number): number | undefined {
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

 * @experimental
 */
export function squeeze(windows: readonly Window[], op: Op, start: number): { start: number; dur: number } | undefined {
  if (!windows.length || op.load > 0 || !op.safe || op.range.min <= 0 || op.range.min >= op.dur) return undefined;
  const end = start + op.dur;
  const from = end - op.range.min;
  return present(windows, from) && present(windows, end) ? { start: from, dur: op.range.min } : undefined;
}

/** The scoped vessel named by a selected output. A bare draw
 * identifies residue only for a producer with a single output.
 * @experimental
 */
export function outputVessel(producer: Op, consumer: Op, index: number, issues?: Set<string>) {
  const { node, path } = producer.x;
  const ref = consumer.x.inputs[index]?.from;
  if (ref === undefined || node.kind !== "op" || (!node.out && ref === path)) return;
  const ports = operationPorts(node, path, ref);
  if (!ports) {
    issues?.add(`${ref}: no such output port`);
    return;
  }
  const [port, other] = ports;
  if (other !== undefined) {
    if (issues && ports.some((p) => Object.hasOwn(node.out?.[p] ?? {}, "vessel")))
      issues.add(`${ref}: specify which output supplies this draw`);
    return;
  }
  const output = port === undefined ? undefined : node.out?.[port];
  if (!output || !Object.hasOwn(output, "vessel")) return;
  const vessel = output["vessel"];
  if (typeof vessel !== "string" || !node.uses?.includes(vessel)) {
    issues?.add(`${ref}: the output must name a vessel used by the step`);
    return;
  }
  // A draw through a use may lack a resolved output port.
  if ((producer.itemUnits || consumer.itemUnits) && consumer.x.inputDraws?.get(index)?.includes("unknown")) {
    issues?.add(`${consumer.x.path}: cannot confirm a vessel for the unresolved draw from ${ref}`);
    return;
  }
  return slotPath(producer.x, vessel);
}

/** A matching slot name does not imply a draw when every input from the
 * producer names another vessel. Preserve indirect draws and unnamed outputs.
 * @experimental
 */
export function drawsFromSlot(consumer: Op, producer: Op, slot: string) {
  let direct = false;
  for (const [index, edge] of consumer.x.inputs.entries()) {
    if (nodeOfRef(edge.from) !== producer.x.path) continue;
    direct = true;
    if ((outputVessel(producer, consumer, index) ?? slot) === slot) return true;
  }
  return !direct || consumer.enters.some((e) => e.from !== producer.x.path && e.producers.includes(producer.x.path));
}

// A dependency may require the producer to finish before the consumer
// starts while later additions still draw from this vessel. Use the
// food's entry point, even when the cook starts the addition earlier.
function finalDraw(consumer: Op, producer: Op, slot: string, taker: Placed) {
  let last = 0;
  for (const { from, producers, index, interject } of consumer.enters) {
    if (!producers.includes(producer.x.path)) continue;
    if (from === producer.x.path && (outputVessel(producer, consumer, index) ?? slot) !== slot) continue;
    const offsets = interjectionOffsets(interject, consumer.dur, taker.end - taker.start);
    last = Math.max(last, offsets.at(-1) ?? 0);
  }
  return taker.start + last;
}

/** One step's output waiting in a vessel, from the step's end until the last draw. */
interface Held {
  readonly by: string;
  readonly slot: string;
  readonly start: number;
  readonly end: number;
  readonly need: Need;
}

// A draw already occupies its own assigned vessels. Count each one
// only in the gaps left before the last draw. Keep all the other vessels
// reserved, including those on the same lane with different capacities.
function betweenDraws(hold: Held, draws: ReadonlyMap<string, Placed[]>, producer: Op): Held[] {
  const { by, slot, start, end, need } = hold;
  if (end <= start) return [];
  const { itemUnits } = producer;
  if (!need.batchItems || !itemUnits || !draws.size) return [hold];
  const gaps = new Map<string, { start: number; end: number; ids: string[]; units: number }>();
  const add = (id: string, from: number, to: number) => {
    if (to <= from) return;
    const key = `${from} ${to}`;
    const gap = gaps.get(key) ?? { start: from, end: to, ids: [], units: 0 };
    gap.ids.push(id);
    gap.units += must(itemUnits, id);
    gaps.set(key, gap);
  };
  for (const id of need.batchItems) {
    let from = start;
    for (const taker of (draws.get(id) ?? []).sort((a, b) => a.start - b.start)) {
      if (taker.start >= end) break;
      add(id, from, taker.start);
      from = Math.max(from, taker.end);
    }
    add(id, from, end);
  }
  return [...gaps.values()].map(({ start, end, ids, units }) => ({
    by,
    slot,
    start,
    end,
    need: { ...need, units, batchItems: ids },
  }));
}

/** The conflict reported for a vessel occupied while its contents wait.
 * @experimental
 */
export const vesselWaitIssue = ({ by, start, end, need }: Omit<Held, "slot">) =>
  `${by}: its output waits ${fmt(end - start)} in a ${need.lane} that another step needs`;

// Report one distinct source, or null when two steps fill the same
// vessel. Portion draws can add several edges from a single producer.
const includeSource = (one: Op | null | undefined, source: Op) => (one === undefined || one === source ? source : null);

function vesselSource(ops: ReadonlyMap<string, Op>, consumer: Op, slot: string) {
  let all: Op | null | undefined;
  let drawn: Op | null | undefined;
  let fixed = false;
  for (const edge of consumer.preds) {
    let source = must(ops, edge.op);
    // Storage reroutes a draw without releasing its assigned vessel.
    if (source.action?.kind === "storage") {
      const producer = ops.get(source.action.source);
      if (!producer?.itemUnits || !producer.needs.some((w) => w.slot === slot && w.batchItems)) continue;
      source = producer;
    }
    if (!source.needs.some((w) => w.slot === slot) || !sharesSlotScope(source, consumer)) continue;
    if (source.itemUnits) {
      if (source.needs.some((w) => w.slot === slot && w.batchItems)) fixed = true;
      // A residue port identifies the source vessel even when
      // the producer's other slots are still pooled.
      if (!drawsFromSlot(consumer, source, slot)) continue;
    }
    all = includeSource(all, source);
    if (!edge.orderOnly) drawn = includeSource(drawn, source);
  }
  // An after-only edge between two portion draws does not supply
  // food. Preserve the original pooled predecessor rule.
  return (fixed ? drawn : all)?.x.path;
}

/**
 * The vessels holding food between steps: a consumer that uses the recipe slot its one predecessor in that
 * slot used takes the food from there. Two predecessors in one slot are left alone: they fill one vessel,
 * and which of them holds it between them isn't written. Steps not in `at` yet hold nothing.

 * @experimental
 */
export function heldIn(ops: ReadonlyMap<string, Op>, at: ReadonlyMap<string, Placed>): Held[] {
  const held = new Map<string, Held & { draws: Map<string, Placed[]> }>();
  for (const consumer of ops.values()) {
    const taker = at.get(consumer.x.path);
    if (!taker || consumer.action || !consumer.preds.length) continue;
    for (const { slot, units, batchItems: taking } of consumer.needs) {
      const by = vesselSource(ops, consumer, slot);
      const source = by === undefined ? undefined : at.get(by);
      if (by === undefined || !source) continue;
      // One ordinary slot can span several vessel types. Reserve the producer's
      // share of each until the consumer's requested count is covered.
      let remaining = units;
      for (const heldNeed of source.needs) {
        const used = heldNeed.vessels?.get(slot);
        if (used === undefined) continue;
        const { lane, capacity } = heldNeed;
        const producer = must(ops, by);
        const batchItems = producer.needs.find((w) => w.slot === slot && w.lanes[0] === lane)?.batchItems;
        const key = JSON.stringify([by, slot, lane]);
        const draw = batchItems ? finalDraw(consumer, producer, slot, taker) : taker.start;
        const end = Math.max(held.get(key)?.end ?? source.end, draw);
        const need = {
          lane,
          capacity,
          units: batchItems ? used : Math.min(remaining, used),
          ...(batchItems && { batchItems }),
        };
        const draws = held.get(key)?.draws ?? new Map<string, Placed[]>();
        if (batchItems && taking) {
          for (const id of taking) {
            if (!batchItems.includes(id)) continue;
            const takers = draws.get(id) ?? [];
            takers.push(taker);
            draws.set(id, takers);
          }
        }
        held.set(key, { by, slot, start: source.end, end, need, draws });
        if (!batchItems) {
          remaining -= need.units;
          if (!remaining) break;
        }
      }
    }
  }
  return [...held.values()].flatMap(({ draws, ...hold }) => betweenDraws(hold, draws, must(ops, hold.by)));
}

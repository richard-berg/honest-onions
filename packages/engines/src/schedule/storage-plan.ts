import type { StorageEntry } from "@honestonions/recipe-schema";
import { type Library, directDrawUntil } from "../core/index.ts";
import { fmt } from "./fmt.ts";
import { type Limit, stepsTime, limitOfEntry } from "./storage.ts";
import {
  type Window,
  type Task,
  type Addition,
  type Timeline,
  type Edge,
  type Op,
  type Placed,
  type Poll,
  type PollingLexicon,
  matchesOp,
  rangeOf,
  unusedTaskId,
  must,
  cmpStr,
} from "./model.ts";
import { drawOffsets, lagOf } from "./interjections.ts";
import { storageFor, storageWork } from "./operations.ts";
import { windowProblem } from "./availability.ts";
import { missingTaskIssue } from "./validation.ts";

type StorageEvents = { enter?: string; exit?: string };

/** The saved event IDs for the storage steps of each producer. */
function storageEvents(tasks: readonly Task[]): Map<string, StorageEvents> {
  const events = new Map<string, StorageEvents>();
  for (const task of tasks) {
    if (task.kind !== "storage") continue;
    const phases = events.get(task.source) ?? {};
    phases[task.phase] = task.node;
    events.set(task.source, phases);
  }
  return events;
}

/** Where a stored output's written `enter` and `exit` steps go: the condition, and what the `exit` step comes before. */
interface Storing {
  readonly condition: string;
  /** The consumer's path; absent when the output is next needed at serving. */
  readonly before?: string;
  /** Consumers that draw their portion as made. */
  readonly direct: ReadonlySet<string>;
  readonly serveDirect: boolean;
  /** Time of the first stored draw, including an addition during a running step. */
  readonly exitAt: number;
}

/** Cleaning and ordering edges draw no food. Only food draws and serving can require storage.
 * Steps must fit before the first stored draw and the limit must cover the last.
 */
function storageDraws(
  op: Op,
  ops: Map<string, Op>,
  at: ReadonlyMap<string, Pick<Task, "start" | "end">>,
  asMade: StorageEntry | undefined,
) {
  const end = must(at, op.x.path).end;
  const until = directDrawUntil(end, asMade);
  const direct = new Set<string>();
  const serveDirect = op.deadline !== undefined && op.deadline.at <= until;
  let exitAt = serveDirect ? Infinity : (op.deadline?.at ?? Infinity);
  let last = op.deadline?.at ?? end;
  let before: string | undefined;
  for (const edge of op.succs) {
    const consumer = must(ops, edge.op);
    if (edge.orderOnly || consumer.action?.kind === "clean") continue;
    // A partial timeline can omit a consumer. Replay the remaining draws and
    // report all missing tasks after reconstructing the selected storage steps.
    const c = at.get(edge.op);
    if (!c) continue;
    for (const offset of drawOffsets(edge, consumer, c.end - c.start)) {
      const draw = c.start + offset;
      last = Math.max(last, draw);
      if (draw <= until) direct.add(edge.op);
      else if (draw < exitAt || (draw === exitAt && (before === undefined || cmpStr(edge.op, before) < 0))) {
        exitAt = draw;
        before = edge.op;
      }
    }
  }
  return {
    direct,
    serveDirect,
    exitAt,
    ...(before === undefined ? {} : { before }),
    firstWait: exitAt - end,
    lastWait: last - end,
  };
}

/** Each stored output's condition in a timeline, as far as its placement says.
 * @experimental
 */
export function tasksStored(ops: Map<string, Op>, placed: readonly Placed[], lib: Library): Task[] {
  return placed.flatMap((p): Task[] => {
    const op = p.action ? undefined : ops.get(p.path);
    const stored = op ? storedIn(op, ops, placed, lib) : undefined;
    return stored === undefined
      ? []
      : [
          {
            kind: "step",
            node: p.path,
            start: p.start,
            end: p.end,
            load: p.load,
            resources: [],
            range: { min: 0 },
            stored,
          },
        ];
  });
}

/** The outputs a placement stores whose condition has steps to place; a pipelined output keeps none.
 * @experimental
 */
export function storagePlan(
  tasks: readonly Task[],
  ops: Map<string, Op>,
  at: ReadonlyMap<string, Pick<Task, "start" | "end">>,
  lib: Library,
): Map<string, Storing> {
  const plan = new Map<string, Storing>();
  for (const t of tasks) {
    const op = ops.get(t.node);
    if (t.kind !== "step" || t.stored === undefined || !op || op.succs.some((e) => e.pipelined !== undefined)) continue;
    const storage = storageFor(op.x, lib);
    const entry = storage?.find((e) => e.condition === t.stored);
    if (!(entry?.enter || entry?.exit)) continue;
    const asMade = storage?.find((s) => !s.condition);
    const draws = storageDraws(op, ops, at, asMade);
    plan.set(t.node, { condition: t.stored, ...draws });
  }
  return plan;
}

/**
 * The ops with each planned output's written `enter` and `exit` steps as ops of their own, so windows and the
 * cook's other work apply to them: the producer, at once `enter`, a wait within the condition's limit, then `exit` at
 * once before the first consumer that needs storage (or serving). Each takes its least duration, and its load is its attention.

 * @experimental
 */
export function withStorageSteps(
  ops: ReadonlyMap<string, Op>,
  plan: ReadonlyMap<string, Storing>,
  lib: Library,
  lexicon: PollingLexicon | undefined,
  issues: string[],
  mode: "placement" | "appended" | "prerequisites" = "placement",
  replay?: { readonly events: ReadonlyMap<string, StorageEvents>; readonly at: ReadonlyMap<string, Task> },
): Map<string, Op> {
  const appended = mode === "appended";
  const out = new Map([...ops].map(([p, o]): [string, Op] => [p, { ...o, preds: [...o.preds], succs: [...o.succs] }]));
  for (const [path, { condition, before, direct, serveDirect }] of [...plan].sort((a, b) => cmpStr(a[0], b[0]))) {
    const producer = must(out, path);
    const entry = storageFor(producer.x, lib)?.find((e) => e.condition === condition);
    if (!entry) continue;
    const limit = limitOfEntry(entry);
    const kept = { max: limit.max, ...(limit.imputed ? { imputed: true } : {}) };
    const step = (which: "enter" | "exit"): Op | undefined => {
      const timing = storageWork(path, entry, which, lexicon, issues);
      if (!timing) return undefined;
      const { written, dur, range, load, safe } = timing;
      // A different event can already hold the usual ID of a missing prerequisite.
      const node = replay ? (replay.events.get(path)?.[which] ?? unusedTaskId(timing.node, replay.at)) : timing.node;
      const op: Op = {
        action: timing.action,
        x: {
          ...producer.x,
          path: node,
          node: { kind: "op", id: which, technique: written.technique, text: written.text },
          inputs: [],
          after: [],
        },
        dur,
        range,
        load,
        poll: timing.poll,
        needs: [],
        heat: [],
        safe,
        enters: [],
        preds: [],
        succs: [],
        control: [],
        ...(appended ? { appendedTo: which === "enter" ? path : (before ?? null) } : {}),
      };
      out.set(node, op);
      return op;
    };
    const join = (from: Op, to: Op, edge: Omit<Edge, "op">) => {
      from.succs.push({ ...edge, op: to.x.path });
      to.preds.push({ ...edge, op: from.x.path });
    };
    const enter = step("enter");
    const exit = step("exit");
    // Appended steps still occupy the cook and have windows, but supplied no edges to placement.
    if (appended) continue;
    const consumers = producer.succs.filter(
      (e) => !e.orderOnly && out.get(e.op)?.action?.kind !== "clean" && !direct.has(e.op),
    );
    for (const edge of consumers) {
      producer.succs.splice(producer.succs.indexOf(edge), 1);
      const { preds } = must(out, edge.op);
      for (let i = preds.length - 1; i >= 0; i--) if (preds[i]?.op === path) preds.splice(i, 1);
    }
    const { deadline } = producer;
    if (!serveDirect) delete producer.deadline;
    if (enter) join(producer, enter, { max: 0 });
    const source = enter ?? producer;
    if (exit) join(source, exit, kept);
    for (const edge of consumers) {
      const consumer = must(out, edge.op);
      const { op: _op, max: _max, imputed: _imputed, ...rest } = edge;
      // Only the first stored draw determines placement. Every stored draw
      // needs the exit, including when it was appended after placement.
      const from = exit && (edge.op === before || mode === "prerequisites") ? exit : source;
      // Only the food goes through storage. The producer itself must still
      // finish before the consumer starts when the recipe says `after`.
      if (from !== producer && rest.atStart === "after") {
        join(producer, consumer, { max: undefined, orderOnly: true });
        delete rest.atStart;
      }
      join(from, consumer, { ...rest, ...(from === exit ? { max: 0 } : kept) });
    }
    if (!deadline || serveDirect) continue;
    if (exit && before === undefined) exit.deadline = { at: deadline.at, max: 0, imputed: false };
    else source.deadline = { at: deadline.at, ...limit };
  }
  return out;
}

/** A saved event can occupy the ID of an omitted step. Leave the event alone and
 * give the missing step and its dependencies a distinct ID for this replay. */
function replayOps(ops: Map<string, Op>, at: ReadonlyMap<string, Task>) {
  const collisions = new Map<string, string>();
  const used = new Set([...ops.keys(), ...at.keys()]);
  for (const [path, op] of ops) {
    const task = at.get(path);
    if (!task || matchesOp(task, op)) continue;
    const id = unusedTaskId(path, used);
    collisions.set(path, id);
    used.add(id);
  }
  if (!collisions.size) return { ops, collisions };

  const idOf = (path: string) => collisions.get(path) ?? path;
  const remap = <T extends { readonly op: string }>(edge: T) => ({ ...edge, op: idOf(edge.op) });
  const renamed = new Map<string, Op>();
  for (const [path, op] of ops) {
    const id = idOf(path);
    renamed.set(id, {
      ...op,
      x: { ...op.x, path: id },
      preds: op.preds.map(remap),
      succs: op.succs.map(remap),
      control: op.control.map(remap),
    });
  }
  return { ops: renamed, collisions };
}

/** Reconstruct the storage steps required by the chosen conditions and report incomplete timelines.
 * @experimental
 */
export function replayStorageSteps(
  ops: Map<string, Op>,
  timeline: Timeline,
  lib: Library,
  lexicon: PollingLexicon | undefined,
  mode: "placement" | "prerequisites" = "placement",
) {
  const at = new Map(timeline.tasks.map((t) => [t.node, t]));
  const events = storageEvents(timeline.tasks);
  const { ops: required, collisions } = replayOps(ops, at);
  const plan = storagePlan(timeline.tasks, required, at, lib);
  const replay = mode === "placement" && timeline.appendedStorage ? "appended" : mode;
  const stepped = plan.size ? withStorageSteps(required, plan, lib, lexicon, [], replay, { events, at }) : required;
  const missing: string[] = [];
  const missingCleanings: string[] = [];
  for (const path of [...stepped.keys()].filter((p) => !at.has(p)).sort(cmpStr)) {
    const op = must(stepped, path);
    const issues = op.action?.kind === "clean" ? missingCleanings : missing;
    issues.push(missingTaskIssue(op));
  }
  return { ops: stepped, missing, missingCleanings, events, collisions };
}

/** Apply the chosen condition's limit to each stored output's food draws and serving time.
 * @experimental
 */
export function limitedBy(
  ops: ReadonlyMap<string, Op>,
  chosen: ReadonlyMap<string, string>,
  lib: Library,
): Map<string, Op> {
  if (!chosen.size) return new Map(ops);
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
          succs: op.succs.map((e) => (e.orderOnly || e.max === undefined ? e : { ...e, max: mine })),
          ...(op.deadline ? { deadline: { ...op.deadline, max: mine } } : {}),
        },
      ];
    }),
  );
}

/** The ops with the outputs of `paths` allowed to wait as long as their longest listed condition keeps them.
 * @experimental
 */
export function keptAhead(ops: ReadonlyMap<string, Op>, paths: Pick<ReadonlySet<string>, "has">): Map<string, Op> {
  const limitFor = (p: string) => (paths.has(p) ? ops.get(p)?.ahead : undefined);
  const relimit = (edge: Edge, limit: Limit | undefined): Edge => {
    if (!limit || edge.orderOnly) return edge;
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
 * sub-recipe is placed as one block (early, in a window that holds it) rather than split at an unstored edge.

 * @experimental
 */
export function wholeAhead(ops: ReadonlyMap<string, Op>, paths: ReadonlySet<string>): Map<string, Op> {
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
  const tie = (from: string, edge: Edge, to: string): Edge => {
    if (!tied.has(`${from}→${to}`)) return edge;
    // A forced wait inside this group cannot extend an author's positive storage limit.
    return { ...edge, max: 0, ...(edge.max && !edge.imputed ? { groupedMax: edge.max } : {}) };
  };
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

/** Each task's additions, in time order, from the placed slices.
 * @experimental
 */
export function additionsByTask(placed: readonly Placed[]): Map<string, Addition[]> {
  const out = new Map<string, Addition[]>();
  for (const p of [...placed].sort((a, b) => a.start - b.start || cmpStr(a.path, b.path))) {
    if (!p.addition) continue;
    const { to, from, at, cost } = p.addition;
    out.set(to, [...(out.get(to) ?? []), { from, at, cost }]);
  }
  return out;
}

/** The op's imputed storage limit, where its output waits at least half of it (for a consumer, or for serving): where the guess matters.
 * @experimental
 */
export function imputedKeep(op: Op, ops: Map<string, Op>, placed: readonly Placed[]): number | undefined {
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

/** Check the limit against the last draw, then the step durations against the first stored draw. */
function storageChoices(
  op: Op,
  ops: Map<string, Op>,
  at: ReadonlyMap<string, Pick<Task, "start" | "end">>,
  storage: readonly StorageEntry[],
) {
  const asMade = storage.find((s) => !s.condition);
  const draws = storageDraws(op, ops, at, asMade);
  const { firstWait, lastWait, before } = draws;
  if (!Number.isFinite(firstWait)) return { fits: [], draws };
  const covering = storage
    .flatMap((s) =>
      s.condition ? [{ condition: s.condition, max: limitOfEntry(s).max, steps: stepsTime(s), exit: !!s.exit }] : [],
    )
    .filter((s) => s.max >= lastWait);
  const fits = covering
    .filter((s) => s.steps <= firstWait)
    .sort((a, b) => a.max - b.max || cmpStr(a.condition, b.condition));
  if (covering.length && !fits.length) {
    const min = Math.min(...covering.map((s) => s.steps));
    return {
      fits,
      draws,
      problem: `${op.x.path}: storage steps need at least ${fmt(min)}, but only ${fmt(firstWait)} are available before ${before ?? "serving"}`,
    };
  }
  return { fits, draws, asMade, uncovered: !covering.length };
}

/** Recheck storage against the supplied times and original food draws.
 * @experimental
 */
export function storageTimingIssues(
  ops: Map<string, Op>,
  placedOps: ReadonlyMap<string, Op>,
  tasks: readonly Task[],
  lib: Library,
): string[] {
  const at = new Map(tasks.map((t) => [t.node, t]));
  const appended = storageEvents(tasks.filter((t) => placedOps.get(t.node)?.appendedTo !== undefined));
  const split = new Set<string>();
  for (const { action, appendedTo } of placedOps.values())
    if (action?.kind === "storage" && appendedTo === undefined) split.add(action.source);
  return tasks.flatMap((t) => {
    const op = ops.get(t.node);
    if (!op || t.kind !== "step") return [];
    const storage = storageFor(op.x, lib);
    if (t.stored !== undefined && !storage?.some((s) => s.condition === t.stored))
      return [`${op.x.path}: ${t.stored} is not a listed storage condition`];
    if (!storage) return [];
    const { problem, fits, draws, asMade, uncovered } = storageChoices(op, ops, at, storage);
    const issues: string[] = [];
    // Appended steps have no placement edges. Check the recorded handoffs
    // against the actual stored draw, not an earlier, direct portion.
    const phases = appended.get(t.node);
    if (phases) {
      let previous: Task = t;
      for (const node of [phases.enter, phases.exit]) {
        if (node === undefined) continue;
        const step = must(at, node);
        if (step.start < previous.end) issues.push(`${node} starts before ${previous.node} ends`);
        previous = step;
      }
      if (previous.end > draws.exitAt) {
        const need = draws.before === undefined ? "serving" : `${draws.before} needs the stored portion`;
        issues.push(`${previous.node}: finishes ${fmt(previous.end - draws.exitAt)} after ${need}`);
      }
    }
    if (problem) return [...issues, problem];
    // Ordinary validation checks the full wait unless placed storage steps split the edge.
    if (!fits.length && (!uncovered || !split.has(t.node))) return issues;
    // A new wait cannot assume storage happened or switch to a longer-lived condition.
    if (t.stored !== undefined) {
      if (!fits.some((s) => s.condition === t.stored)) issues.push(`${op.x.path}: ${t.stored} cannot cover this wait`);
    } else if (!asMade) issues.push(`${op.x.path}: waiting requires a listed storage condition`);
    return issues;
  });
}

/**
 * The listed condition the op's output waits in: the one with the shortest limit that covers its longest wait,
 * and whose written `enter` and `exit` steps fit before the first stored draw (`withStorageSteps` places them).
 * Unset while it still keeps as made, and for storage with an as-made entry that no timeline had to pass.

 * @experimental
 */
export function storedIn(
  op: Op,
  ops: Map<string, Op>,
  placed: readonly Placed[],
  lib: Library,
  issues: string[] = [],
): string | undefined {
  const storage = storageFor(op.x, lib);
  if (!storage) return undefined;
  const at = new Map(placed.map((p) => [p.path, p]));
  const { fits, asMade, problem } = storageChoices(op, ops, at, storage);
  if (problem) issues.push(problem);
  if (!fits.length || (asMade && !op.stored)) return undefined;
  // A consumer that needs a state is reached by a condition's `exit` step: waiting past as made, only those bridge it.
  const needs = op.succs.filter((s) => s.requires);
  const bridging = needs.length ? fits.filter((s) => s.exit) : fits;
  if (!bridging.length)
    issues.push(
      ...needs.map(
        (s) =>
          `${op.x.path}: ${s.op} needs it at ${(s.requires ?? []).join(", ")}, but no condition it can wait in has an exit step to reach it`,
      ),
    );
  return (bridging[0] ?? fits[0])?.condition;
}

type Appended = Placed & { readonly poll: Poll | undefined };

/**
 * The fallback where the storage steps couldn't be placed (see `withStorageSteps()`): inferred tasks for each stored
 * output's written `enter` step (right after its producer) and `exit` step (ending at the first stored draw,
 * or at serving), each at its least duration. They count against cook capacity but don't change the goals.
 * Keep polling warnings separate from window violations when comparing placements.

 * @experimental
 */
export function storageSteps(
  plan: ReadonlyMap<string, Storing>,
  ops: Map<string, Op>,
  placed: readonly Placed[],
  lib: Library,
  windows: readonly Window[],
  lexicon: PollingLexicon | undefined,
) {
  const issues: string[] = [];
  const windowIssues: string[] = [];
  const at = new Map(placed.map((p) => [p.path, p]));
  const steps = [...plan].flatMap(([path, { condition, exitAt }]): Appended[] => {
    const op = must(ops, path);
    const entry = storageFor(op.x, lib)?.find((s) => s.condition === condition);
    if (!entry) return [];
    const t = must(at, path);
    const step = (which: "enter" | "exit", from: number, dir: 1 | -1): Appended[] => {
      const timing = storageWork(path, entry, which, lexicon, issues);
      if (!timing) return [];
      const { node, dur, range, load, safe } = timing;
      const [start, end] = dir === 1 ? [from, from + dur] : [from - dur, from];
      windowIssues.push(...windowProblem(windows, { node, load, safe }, { start, end }));
      return [
        {
          path: node,
          start,
          end,
          load,
          poll: timing.poll,
          needs: [],
          heat: [],
          action: { ...timing.action, range: rangeOf(range) },
        },
      ];
    };
    return [...step("enter", t.end, 1), ...(Number.isFinite(exitAt) ? step("exit", exitAt, -1) : [])];
  });
  return { steps, issues, windowIssues };
}

import { useEffect, useRef, useState } from "react";
import type { Schemas } from "../api/client.ts";
import { ring } from "./alarm.ts";

type Task = Schemas["CookTask"];
type Step = Schemas["CookStep"];

/** The part of a recorded event a timer reads: its type, the step it names, and when it happened. */
export type RecordedEvent = Pick<Schemas["CookEvent"], "type" | "node" | "at">;

/** A timer that is running: the step it times, the range it counts, and when it began (ms since the epoch). */
export type Timer = {
  node: string;
  text: string;
  startedAt: number;
  min: number;
  max: number | undefined;
};

/** A range a timer counts through, in seconds; `max` is absent unless it's above `min`. */
export type TimerRange = { min: number; max: number | undefined };

/**
 * The seconds a step's task runs, or none when the step is untimed: no task for it (an L0 recipe's op), or a
 * task that takes no time. A `max` no higher than `min` is dropped, so a single duration rings once.
 */
export function rangeOf(tasks: readonly Task[], node: string): TimerRange | undefined {
  const task = tasks.find((candidate) => candidate.node === node);
  if (task === undefined || task.range.min <= 0) return undefined;
  const max = task.range.max;
  return { min: task.range.min, max: max !== undefined && max > task.range.min ? max : undefined };
}

/**
 * The timers running now, in the order they started: each step's latest `timer-start` that no later
 * `timer-stop` follows. A timer begins at its event's `at`, which for one recorded on this visit is the tap.
 */
export function runningTimers(
  steps: readonly Step[],
  tasks: readonly Task[],
  events: readonly RecordedEvent[],
): Timer[] {
  const startedAt = new Map<string, number>();
  const order: string[] = [];
  for (const event of events) {
    const node = event.node;
    if (node === null) continue;
    if (event.type === "timer-start") {
      const at = order.indexOf(node);
      if (at !== -1) order.splice(at, 1);
      order.push(node);
      startedAt.set(node, Date.parse(event.at));
    } else if (event.type === "timer-stop") {
      startedAt.delete(node);
      const at = order.indexOf(node);
      if (at !== -1) order.splice(at, 1);
    }
  }
  const timers: Timer[] = [];
  for (const node of order) {
    const began = startedAt.get(node);
    const step = steps.find((candidate) => candidate.node === node);
    const range = rangeOf(tasks, node);
    if (began === undefined || step === undefined || range === undefined) continue;
    timers.push({ node, text: step.text, startedAt: began, min: range.min, max: range.max });
  }
  return timers;
}

/** Seconds as a clock: `M:SS`, or `H:MM:SS` from an hour. */
function clockOf(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${rest}`;
  return `${minutes}:${rest}`;
}

/** What a timer says at `now`: the time left, that it's time to check, or that it's up. */
export function statusOf(timer: Timer, now: number): string {
  const left = Math.ceil((timer.startedAt + timer.min * 1000 - now) / 1000);
  if (left > 0) return `${clockOf(left)} left`;
  const max = timer.max;
  if (max === undefined) return "Time's up";
  const untilMax = Math.ceil((timer.startedAt + max * 1000 - now) / 1000);
  return untilMax > 0 ? `Check now. Up to ${clockOf(untilMax)} more` : "Time's up";
}

/** The time now, kept fresh every second while `active`, so a running timer's words change as it counts. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, [active]);
  return now;
}

/** What a timer has already rung at, so a range rings at each end once. */
type Rung = { min: boolean; max: boolean };

/**
 * Rings each timer once as it crosses its low end and again as it crosses its high end. A timer that first
 * shows with a time already past (a reload) counts as rung, so a page that was closed doesn't ring for it.
 */
export function useAlarms(timers: readonly Timer[], now: number): void {
  const rung = useRef(new Map<string, Rung>());
  useEffect(() => {
    const live = new Set<string>();
    for (const timer of timers) {
      const key = `${timer.node}:${timer.startedAt}`;
      const elapsed = (now - timer.startedAt) / 1000;
      const max = timer.max;
      const before = rung.current.get(key) ?? { min: elapsed >= timer.min, max: max === undefined || elapsed >= max };
      const due = (!before.min && elapsed >= timer.min) || (!before.max && max !== undefined && elapsed >= max);
      rung.current.set(key, {
        min: before.min || elapsed >= timer.min,
        max: before.max || (max !== undefined && elapsed >= max),
      });
      live.add(key);
      if (due) ring();
    }
    for (const key of [...rung.current.keys()]) {
      if (!live.has(key)) rung.current.delete(key);
    }
  }, [timers, now]);
}

/** The running timers, in the order started, each with what's left and a way to stop it. */
export function Timers(props: {
  timers: readonly Timer[];
  now: number;
  saving: boolean;
  onStop: (timer: Timer) => void;
}) {
  const { timers, now, saving, onStop } = props;
  if (timers.length === 0) return null;
  return (
    <section aria-label="Timers">
      <h2>Timers</h2>
      <ul>
        {timers.map((timer) => (
          <li key={timer.node} className="cook-timer">
            <span className="cook-timer-step">{timer.text}</span>
            <span className="cook-timer-status">{statusOf(timer, now)}</span>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                onStop(timer);
              }}
            >
              Stop
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

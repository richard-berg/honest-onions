import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { armSound } from "../ui/alarm.ts";
import { Loaded } from "../ui/loaded.tsx";
import { Page } from "../ui/page.tsx";
import { rangeOf, runningTimers, Timers, useAlarms, useNow } from "../ui/timers.tsx";
import { useWakeLock } from "../ui/useWakeLock.ts";

type Cook = Schemas["Cook"];
type Step = Schemas["CookStep"];
type Task = Schemas["CookTask"];
type Replan = Schemas["CookReplan"];
type EventType = Schemas["CookEventType"];

/** The part of a recorded event a visit reads: its id, its type, the step it names, and when it happened. */
type Recorded = Pick<Schemas["CookEvent"], "id" | "type" | "node" | "at">;

/** Where a step is, read from the events that name it. */
type StepState = "done" | "running" | "waiting";

/** The words for a Cook that can't be shown; anything else keeps `Loaded`'s default. */
function failureOf(status: number): string | undefined {
  if (status === 404) return "We couldn't find that cook.";
  return undefined;
}

/**
 * Where each step is: done when an event names it done, running when one started it and none finished it,
 * and waiting otherwise. Other event types say nothing about a step.
 */
function stepStates(steps: readonly Step[], events: readonly Recorded[]): StepState[] {
  const named = (type: EventType) =>
    new Set(events.filter((event) => event.type === type && event.node !== null).map((event) => event.node));
  const done = named("step-done");
  const started = named("step-start");
  return steps.map((step) => (done.has(step.node) ? "done" : started.has(step.node) ? "running" : "waiting"));
}

/**
 * When each running step started, by its node: its earliest `step-start` or `timer-start`, unless a
 * `step-done` names it. Events on nodes this Cook has no step for are ignored.
 */
function runningFrom(events: readonly Recorded[], steps: readonly Step[]): Map<string, number> {
  const nodes = new Set(steps.map((step) => step.node));
  const done = new Set(
    events.filter((event) => event.type === "step-done" && event.node !== null).map((event) => event.node),
  );
  const started = new Map<string, number>();
  for (const event of events) {
    const node = event.node;
    if (node === null || !nodes.has(node) || done.has(node)) continue;
    if (event.type !== "step-start" && event.type !== "timer-start") continue;
    const at = Date.parse(event.at);
    const first = started.get(node);
    if (first === undefined || at < first) started.set(node, at);
  }
  return started;
}

/** How long a step may run before it is overrunning: the longest of its timer range, else its shortest. */
function overrunAfter(tasks: readonly Task[], node: string): number | undefined {
  const range = rangeOf(tasks, node);
  return range === undefined ? undefined : (range.max ?? range.min);
}

/** A moment as the cook reads it, in their own time zone. */
function timeOf(when: Date | string): string {
  return new Date(when).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The server's clock offset from this device's, from a Cook's `now`; zero when it's missing or unparseable. */
function offsetOf(now: string | undefined): number {
  if (now === undefined) return 0;
  const server = Date.parse(now);
  return Number.isNaN(server) ? 0 : server - Date.now();
}

/** The server's events plus this visit's that the server's list doesn't have, in `at` order (a stable sort). */
function mergeEvents(server: readonly Recorded[], visit: readonly Recorded[]): Recorded[] {
  const seen = new Set(server.map((event) => event.id));
  const merged = [...server, ...visit.filter((event) => !seen.has(event.id))];
  return merged.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/** Waiting steps sorted by their task's start in the latest replan, else the stored timeline (stable). */
function orderWaiting(waiting: readonly Step[], replan: Replan | undefined, tasks: readonly Task[]): Step[] {
  if (replan === undefined || replan.tasks.length === 0) return [...waiting];
  const startOf = (node: string): number =>
    replan.tasks.find((task) => task.node === node)?.start ??
    tasks.find((task) => task.node === node)?.start ??
    Number.POSITIVE_INFINITY;
  return waiting
    .map((step, index) => ({ step, index, start: startOf(step.node) }))
    .sort((left, right) => (left.start === right.start ? left.index - right.index : left.start - right.start))
    .map((entry) => entry.step);
}

/**
 * The lines saying what to add to a step and when, from its task's additions. Times count from `started` when
 * the step is running, else from its planned start.
 */
function Additions({
  step,
  task,
  serveBy,
  started,
}: {
  step: Step;
  task: Task | undefined;
  serveBy: string;
  started: number | undefined;
}) {
  if (task?.additions === undefined || task.additions.length === 0) return null;
  const start = started ?? Date.parse(serveBy) + task.start * 1000;
  const parts = (from: string) => task.additions?.filter((addition) => addition.from === from).length ?? 0;
  return (
    <ul aria-label="Additions">
      {task.additions.map((addition) => {
        const source = step.additions?.find((candidate) => candidate.from === addition.from);
        const amount = typeof source?.amount === "string" ? ` (${source.amount})` : "";
        const split = parts(addition.from) > 1 ? `, in ${String(parts(addition.from))} parts` : "";
        return (
          <li key={`${addition.from}@${String(addition.at)}`}>
            {timeOf(new Date(start + (addition.at - task.start) * 1000))}: add {source?.name ?? addition.from}
            {amount}
            {split}
          </li>
        );
      })}
    </ul>
  );
}

/** What goes wrong short of or past a step's endpoint, under its words. */
function Warnings({ step }: { step: Step }) {
  if (step.warnings === undefined) return null;
  return (
    <ul aria-label="Warnings">
      {step.warnings.map((warning) => (
        <li key={warning}>{warning}</li>
      ))}
    </ul>
  );
}

/** One cook's steps, one at a time: what's now, what's running, and what's coming. */
function Focus({ cook }: { cook: Cook }) {
  useWakeLock();
  const api = useApi();
  // The Cook's events as last fetched, plus the events this visit recorded; a finished step never waits on a refetch.
  const [serverEvents, setServerEvents] = useState<readonly Recorded[]>(cook.events);
  const [visitEvents, setVisitEvents] = useState<readonly Recorded[]>([]);
  const events = useMemo(() => mergeEvents(serverEvents, visitEvents), [serverEvents, visitEvents]);
  const [offset, setOffset] = useState(() => offsetOf(cook.now));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  const [replan, setReplan] = useState<Replan>();
  const [replanFailed, setReplanFailed] = useState(false);
  const replanSeq = useRef(0);
  const localEventId = useRef(0);
  // The steps already replanned on their own, so one that overruns asks once, not on every tick.
  const autoReplanned = useRef(new Set<string>());

  const states = stepStates(cook.steps, events);
  const stepsIn = (state: StepState) => cook.steps.filter((_step, index) => states[index] === state);
  const waiting = orderWaiting(stepsIn("waiting"), replan, cook.timeline.tasks);
  const current = waiting[0];
  const coming = waiting.slice(1);
  const running = stepsIn("running");
  const startedAt = runningFrom(events, cook.steps);
  const additionsFor = (step: Step) => (
    <Additions
      step={step}
      task={
        replan?.tasks.find((task) => task.node === step.node) ??
        cook.timeline.tasks.find((task) => task.node === step.node)
      }
      serveBy={cook.serveBy}
      started={startedAt.get(step.node)}
    />
  );

  // A step runs without the cook while its task needs none of their attention; a step with no task (an L0
  // recipe's op) is done by hand.
  const passive = (step: Step) => cook.timeline.tasks.some((task) => task.node === step.node && task.load === 0);

  const record = async (type: EventType, node: string) => {
    setSaving(true);
    setMessage(undefined);
    try {
      const { data, response } = await api.POST("/api/v1/cooks/{id}/events", {
        params: { path: { id: cook.id } },
        body: { type, node },
      });
      if (!response.ok) {
        setMessage("That didn't save. Try again.");
        return;
      }
      const answeredAt = data?.at;
      const at = answeredAt === undefined ? new Date().toISOString() : answeredAt;
      const id = data?.id ?? `${type}-${node}-${String(++localEventId.current)}`;
      setVisitEvents((recorded) => [...recorded, { id, type, node, at }]);
    } catch {
      setMessage("That didn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  /** Replaces the shown timeline with the one the API replans from what has happened, or says it couldn't. */
  const askReplan = useCallback(async () => {
    const seq = ++replanSeq.current;
    try {
      const { data, response } = await api.GET("/api/v1/cooks/{id}/replan", {
        params: { path: { id: cook.id } },
      });
      if (seq !== replanSeq.current) return;
      if (!response.ok || data === undefined) {
        setReplanFailed(true);
        return;
      }
      setReplan(data);
      setReplanFailed(false);
    } catch {
      if (seq !== replanSeq.current) return;
      setReplanFailed(true);
    }
  }, [api, cook.id]);

  // Fetches the Cook every ten seconds while the page is open, one request at a time, so another device's
  // events show here. Only events and the clock offset come from the answer; a failed refetch is silent.
  useEffect(() => {
    let alive = true;
    let inFlight = false;
    const abort = new AbortController();
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const { data, response } = await api.GET("/api/v1/cooks/{id}", {
          params: { path: { id: cook.id } },
          signal: abort.signal,
        });
        if (!alive || !response.ok || data === undefined) return;
        setServerEvents(data.events);
        setOffset(offsetOf(data.now));
      } catch {
        // A failed refetch is silent; the next one still runs.
      } finally {
        inFlight = false;
      }
    };
    const tick = setInterval(() => {
      void refresh();
    }, 10_000);
    return () => {
      alive = false;
      abort.abort();
      clearInterval(tick);
    };
  }, [api, cook.id]);

  // A timer runs until it's stopped, whatever the current step is; the page keeps its countdown fresh while
  // one does, and also while a step runs, so a step that overruns is noticed.
  const timers = runningTimers(cook.steps, cook.timeline.tasks, events);
  const deviceNow = useNow(timers.length > 0 || running.length > 0);
  const now = deviceNow + offset;
  useAlarms(timers, now);

  // Replans once each time a running step passes its longest time, so the cook sees the new serve time.
  useEffect(() => {
    for (const [node, started] of runningFrom(events, cook.steps)) {
      const over = overrunAfter(cook.timeline.tasks, node);
      if (over === undefined || autoReplanned.current.has(node)) continue;
      if (now - started < over * 1000) continue;
      autoReplanned.current.add(node);
      void askReplan();
    }
  }, [now, events, cook.steps, cook.timeline.tasks, askReplan]);
  const timed = (step: Step) => rangeOf(cook.timeline.tasks, step.node) !== undefined;
  const offerTimer = (step: Step) => timed(step) && !timers.some((timer) => timer.node === step.node);
  const startTimer = (step: Step) => {
    // Sound is blocked until a tap, so the tap that starts the timer is also the one that readies it.
    armSound();
    void record("timer-start", step.node);
  };

  return (
    <>
      <section aria-label="Now">
        {current === undefined ? (
          <p className="cook-now">{running.length === 0 ? "All done." : "Waiting on what's running."}</p>
        ) : (
          <>
            <p className="cook-now">{current.text}</p>
            <Warnings step={current} />
            {current.recipe === null ? null : <p>{current.recipe}</p>}
            {current.ingredients.length === 0 ? null : (
              <ul>
                {current.ingredients.map((ingredient) => (
                  <li key={ingredient.name}>
                    {ingredient.amount === null ? ingredient.name : `${ingredient.name}: ${ingredient.amount}`}
                  </li>
                ))}
              </ul>
            )}
            {additionsFor(current)}
            <button
              type="button"
              className="cook-next"
              disabled={saving}
              onClick={() => {
                void record(passive(current) ? "step-start" : "step-done", current.node);
              }}
            >
              Next
            </button>
            {offerTimer(current) ? (
              <button
                type="button"
                className="cook-timer-start"
                disabled={saving}
                onClick={() => {
                  startTimer(current);
                }}
              >
                Start timer
              </button>
            ) : null}
          </>
        )}
      </section>
      {cook.timeline.issues.length === 0 ? null : (
        <section aria-label="Problems">
          <h2>Problems</h2>
          <ul>
            {cook.timeline.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </section>
      )}
      <button
        type="button"
        className="cook-replan"
        onClick={() => {
          void askReplan();
        }}
      >
        Replan
      </button>
      <Timers
        timers={timers}
        now={now}
        saving={saving}
        onStop={(timer) => {
          void record("timer-stop", timer.node);
        }}
      />
      {running.length === 0 ? null : (
        <section aria-label="Running">
          <h2>Running</h2>
          <ul>
            {running.map((step) => (
              <li key={step.node}>
                {step.text}
                <Warnings step={step} />
                {additionsFor(step)}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    void record("step-done", step.node);
                  }}
                >
                  Done
                </button>
                {offerTimer(step) ? (
                  <button
                    type="button"
                    className="cook-timer-start"
                    disabled={saving}
                    onClick={() => {
                      startTimer(step);
                    }}
                  >
                    Start timer
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {coming.length === 0 ? null : (
        <section aria-label="Coming up">
          <h2>Coming up</h2>
          <ul>
            {coming.map((step) => (
              <li key={step.node}>{step.text}</li>
            ))}
          </ul>
        </section>
      )}
      {replan === undefined ? null : (
        <section aria-label="Replanned">
          <h2>Replanned</h2>
          {replan.moved.length === 0 ? (
            <p>Still on time: nothing moves.</p>
          ) : (
            <>
              <p>New serve time: {timeOf(replan.serveBy)}</p>
              <ul>
                {replan.moved.map((move) => (
                  <li key={move.node}>
                    {cook.steps.find((step) => step.node === move.node)?.text ?? move.node} at{" "}
                    {timeOf(new Date(Date.parse(cook.serveBy) + move.start * 1000))}
                  </li>
                ))}
              </ul>
            </>
          )}
          {replan.issues.length === 0 ? null : (
            <ul aria-label="Problems">
              {replan.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </section>
      )}
      {replanFailed ? <p role="alert">Couldn't replan. Try again.</p> : null}
      {message === undefined ? null : <p role="alert">{message}</p>}
    </>
  );
}

/** A Cook's focus mode: one step at a time, from the step the events left off at. */
export function CookPage() {
  const api = useApi();
  const id = useParams().cookId ?? "";
  const load = useCallback(
    (signal: AbortSignal) => api.GET("/api/v1/cooks/{id}", { params: { path: { id } }, signal }),
    [api, id],
  );
  const cook = useLoad(load);
  const title = cook.state === "ready" ? cook.data.title : "Cook";
  return (
    <Page title={title}>
      <Loaded load={cook} failure={failureOf}>
        {(data) => <Focus cook={data} />}
      </Loaded>
    </Page>
  );
}

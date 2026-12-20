import { useCallback, useState } from "react";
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
type EventType = Schemas["CookEventType"];

/** The part of a recorded event a visit reads: its type, the step it names, and when it happened. */
type Recorded = Pick<Schemas["CookEvent"], "type" | "node" | "at">;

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

/** One cook's steps, one at a time: what's now, what's running, and what's coming. */
function Focus({ cook }: { cook: Cook }) {
  useWakeLock();
  const api = useApi();
  // The Cook as it arrived, plus the events this visit recorded; a finished step never waits on a refetch.
  const [events, setEvents] = useState<readonly Recorded[]>(cook.events);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();

  const states = stepStates(cook.steps, events);
  const stepsIn = (state: StepState) => cook.steps.filter((_step, index) => states[index] === state);
  const waiting = stepsIn("waiting");
  const current = waiting[0];
  const coming = waiting.slice(1);
  const running = stepsIn("running");

  // A step runs without the cook while its task needs none of their attention; a step with no task (an L0
  // recipe's op) is done by hand.
  const passive = (step: Step) => cook.timeline.tasks.some((task) => task.node === step.node && task.load === 0);

  const record = async (type: EventType, node: string) => {
    setSaving(true);
    setMessage(undefined);
    try {
      const { response } = await api.POST("/api/v1/cooks/{id}/events", {
        params: { path: { id: cook.id } },
        body: { type, node },
      });
      if (!response.ok) {
        setMessage("That didn't save. Try again.");
        return;
      }
      setEvents((recorded) => [...recorded, { type, node, at: new Date().toISOString() }]);
    } catch {
      setMessage("That didn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  // A timer runs until it's stopped, whatever the current step is; the page keeps its countdown fresh while
  // one does.
  const timers = runningTimers(cook.steps, cook.timeline.tasks, events);
  const now = useNow(timers.length > 0);
  useAlarms(timers, now);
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

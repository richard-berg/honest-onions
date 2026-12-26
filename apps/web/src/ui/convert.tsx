import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import type { Schemas } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { useLoad } from "../api/useLoad.ts";
import { recipePath } from "../recipe-path.ts";
import { useWrite } from "./useWrite.ts";

type Conversion = Schemas["Conversion"];

/** How long the page waits before it looks at a conversion again. */
const AGAIN_MS = 2000;

/** The draft a conversion left, ready to read and review beside its source. */
function DraftReady({ ref }: { readonly ref: string }) {
  return (
    <p>
      <span>The draft is ready.</span> <Link to={`${recipePath(ref)}/review`}>Review the draft</Link>
    </p>
  );
}

/** Converts an imported recipe: the button, then the conversion the address names and what came of it. */
export function Convert({ ref }: { readonly ref: string }) {
  const api = useApi();
  const [searchParams, setSearchParams] = useSearchParams();
  const id = searchParams.get("conversion");
  // A queue that answered with the id the address already names is a new conversion, so `Follow` starts over.
  const [attempt, setAttempt] = useState(0);
  const { saving: sending, message, write } = useWrite();

  /** Queues converting this recipe, then puts its id in the address for `Follow` to watch. */
  const queue = () =>
    write(async () => {
      const { data, error, response } = await api.POST("/api/v1/conversions", { body: { ref } });
      if (response.status === 202 && data !== undefined) {
        const next = new URLSearchParams(searchParams);
        next.set("conversion", data.id);
        setAttempt((each) => each + 1);
        setSearchParams(next, { replace: true });
        return undefined;
      }
      return response.status === 409 && error?.detail === "no conversion model is configured"
        ? "Conversion isn't set up on this server."
        : "Couldn't convert this recipe. Try again.";
    }, "Couldn't convert this recipe. Try again.");

  const button = (
    <button
      type="button"
      disabled={sending}
      onClick={() => {
        void queue();
      }}
    >
      Convert this recipe
    </button>
  );

  return (
    <>
      {id === null ? (
        <Start ref={ref} button={button} />
      ) : (
        <Follow key={`${ref}:${id}:${attempt}`} ref={ref} id={id} button={button} />
      )}
      {message === undefined ? null : <p role="alert">{message}</p>}
    </>
  );
}

/** The draft check before any conversion: a draft already waiting is linked, and anything else offers the button. */
function Start({ ref, button }: { readonly ref: string; readonly button: ReactNode }) {
  const api = useApi();
  const load = useCallback(
    (signal: AbortSignal) => api.GET("/api/v1/recipes/{ref}/draft", { params: { path: { ref } }, signal }),
    [api, ref],
  );
  const draft = useLoad(load);
  if (draft.state === "loading") return null;
  return draft.state === "ready" ? <DraftReady ref={ref} /> : <>{button}</>;
}

/** One conversion: the server's latest word on it, looked at again while it is still going. */
function Follow(props: { readonly ref: string; readonly id: string; readonly button: ReactNode }) {
  const { ref, id, button } = props;
  const api = useApi();
  const [seen, setSeen] = useState<Conversion | "unknown" | "mismatch">();

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const { data, response } = await api.GET("/api/v1/conversions/{id}", {
          params: { path: { id } },
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        // An id the server doesn't know names no conversion here, so the button is offered again.
        if (response.status === 404) {
          setSeen("unknown");
          return;
        }
        if (!response.ok || data === undefined) {
          timer = setTimeout(() => void look(), AGAIN_MS);
          return;
        }
        if (data.ref !== ref) {
          setSeen("mismatch");
          return;
        }
        setSeen(data);
        // A conversion still going is looked at again; one that is done or failed is not.
        if (data.status === "queued" || data.status === "running") timer = setTimeout(() => void look(), AGAIN_MS);
      } catch {
        if (abort.signal.aborted) return;
        // A read that failed otherwise keeps what is shown and asks again.
        timer = setTimeout(() => void look(), AGAIN_MS);
      }
    };
    void look();
    return () => {
      abort.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, id, ref]);

  if (seen === "unknown") return <>{button}</>;
  if (seen === "mismatch") return <Start ref={ref} button={button} />;
  if (seen === undefined) return null;
  if (seen.status === "queued") return <p role="status">Conversion queued.</p>;
  if (seen.status === "running") return <p role="status">Converting…</p>;
  if (seen.status === "done") return <DraftReady ref={ref} />;
  return (
    <>
      <p role="alert">
        {seen.error === null ? "Couldn't convert this recipe." : `Couldn't convert this recipe: ${seen.error}`}
      </p>
      {button}
    </>
  );
}

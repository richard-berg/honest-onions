import { useEffect, useState } from "react";
import type { Schemas } from "./client.ts";

/** What a GET has come to. `status` is 0 when no response arrived. */
export type Load<T> =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly data: T }
  | { readonly state: "failed"; readonly status: number };

/** The shape of an `openapi-fetch` result. */
export interface ApiResult<T> {
  readonly data?: T;
  readonly error?: Schemas["Problem"] | undefined;
  readonly response: Response;
}

/** Runs `load` on mount and whenever it changes (wrap it in `useCallback`), aborting the last run. */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<ApiResult<T>>): Load<T> {
  const [result, setResult] = useState<{ load: typeof load; value: Load<T> }>();
  useEffect(() => {
    const abort = new AbortController();
    const settle = (value: Load<T>) => {
      if (!abort.signal.aborted) setResult({ load, value });
    };
    load(abort.signal).then(
      ({ data, response }) => {
        settle(
          response.ok && data !== undefined ? { state: "ready", data } : { state: "failed", status: response.status },
        );
      },
      () => {
        settle({ state: "failed", status: 0 });
      },
    );
    return () => {
      abort.abort();
    };
  }, [load]);
  // A result for an earlier `load` is stale.
  return result?.load === load ? result.value : { state: "loading" };
}

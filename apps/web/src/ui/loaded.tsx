import type { ReactNode } from "react";
import type { Load } from "../api/useLoad.ts";

/** A load's three states, announced to screen readers. `failure` words a status; the default is generic. */
export function Loaded<T>(props: {
  load: Load<T>;
  failure?: (status: number) => string | undefined;
  children: (data: T) => ReactNode;
}) {
  const { load, failure, children } = props;
  if (load.state === "loading") return <p role="status">Loading…</p>;
  if (load.state === "failed")
    return <p role="alert">{failure?.(load.status) ?? "Something went wrong. Try reloading the page."}</p>;
  return children(load.data);
}

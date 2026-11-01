import type { Expansion } from "../core/index.ts";
import { fmt } from "./fmt.ts";
import type { Timeline } from "./index.ts";

/** Clock text for a time relative to the deadline: "13:05", or "21:30 (1 day before)". */
export function clock(t: number, serveBy: number): string {
  const abs = serveBy * 60 + t;
  const day = Math.floor(abs / 86400);
  const m = Math.round((abs - day * 86400) / 60) % 1440;
  const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return day < 0 ? `${hhmm} (${-day} day${day < -1 ? "s" : ""} before)` : hhmm;
}

/** A text timeline: each step with its time, the cook's load, and its lanes; then each lane's busy times; then the goals. `serveBy` is minutes after midnight. */
export function renderTimeline(tl: Timeline, exp: Expansion, serveBy: number): string {
  const nodes = new Map(exp.nodes.map((n) => [n.path, n]));
  const label = (path: string) => {
    const n = nodes.get(path)?.node;
    return n?.kind === "op" ? `${path} (${n.technique})` : path;
  };
  const loaded = tl.tasks.filter((t) => t.load > 0 && t.end > t.start);
  const first = loaded.length ? Math.min(...loaded.map((t) => t.start)) : 0;
  const L = [`schedule (${tl.mode === "jit" ? "just in time" : "relaxed"}): serve by ${clock(0, serveBy)}; start by ${clock(first, serveBy)}, ${fmt(-first)} before`, ""];
  for (const t of tl.tasks) {
    const who = t.load === 100 ? "cook" : t.load > 0 ? `cook ${t.load}%` : "";
    L.push(`  ${clock(t.start, serveBy).padEnd(5)}–${clock(t.end, serveBy).padEnd(5)}  ${fmt(t.end - t.start).padStart(12)}  ${who.padEnd(8)} ${label(t.node)}  [${t.resources.filter((r) => r !== "cook").join(", ")}]`);
  }
  const lanes = [...new Set(tl.tasks.flatMap((t) => t.resources))];
  L.push("", "lanes:");
  for (const lane of lanes) {
    const busy = tl.tasks.filter((t) => t.resources.includes(lane) && t.end > t.start);
    L.push(`  ${lane}: ` + busy.map((t) => `${clock(t.start, serveBy)}–${clock(t.end, serveBy)} ${t.node}`).join(" · "));
  }
  L.push("", `goals: freshness ${tl.goals.F} (waits as a share of storage life), span ${fmt(tl.goals.S)}, overload ${fmt(tl.goals.O)} above 70% per 20 min`);
  if (tl.issues.length) L.push("", "issues:", ...tl.issues.map((i) => `  ! ${i}`));
  return L.join("\n");
}

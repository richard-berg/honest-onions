import type { Expansion } from "../core/index.ts";
import { fmt, setting } from "./fmt.ts";
import type { Task, Timeline } from "./index.ts";

/**
 * Clock text for a time relative to the deadline: "13:05", or "21:30 (1 day before)".
 * @experimental
 */
export function clock(t: number, serveBy: number): string {
  const abs = serveBy * 60 + t;
  const total = Math.round(abs / 60);
  const day = Math.floor(total / 1440);
  const m = total - day * 1440;
  const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return day < 0 ? `${hhmm} (${-day} day${day < -1 ? "s" : ""} before)` : hhmm;
}

function inferredAction(node: string): string {
  if (node.startsWith("clean@")) return "clean";
  if (node.startsWith("move@")) return "move";
  if (node.startsWith("wash@")) return "wash";
  if (node.endsWith(":enter")) return "enter storage";
  if (node.endsWith(":exit")) return "exit storage";
  return "preheat";
}

/**
 * A text timeline: each step with its time, the cook's load, and its lanes; then each lane's busy times; then the goals. `serveBy` is minutes after midnight.
 * @experimental
 */
export function renderTimeline(tl: Timeline, exp: Expansion, serveBy: number): string {
  const nodes = new Map(exp.nodes.map((n) => [n.path, n]));
  const label = (t: Task) => {
    if (t.inferred) return `${t.node} (${inferredAction(t.node)}; inferred)`;
    const n = nodes.get(t.node)?.node;
    return n?.kind === "op" ? `${t.node} (${n.technique})` : t.node;
  };
  const lanesOf = (t: Task) =>
    t.resources
      .filter((r) => r !== "cook")
      .map((r) => (t.settings?.[r] !== undefined ? `${r} @ ${setting(t.settings[r])}` : r));
  let first = Infinity;
  for (const t of tl.tasks) {
    if (t.load > 0 && t.end > t.start) first = Math.min(first, t.start);
    for (const a of t.additions ?? []) if (a.cost > 0) first = Math.min(first, a.at);
  }
  if (first === Infinity) first = 0;
  const L = [
    `schedule (${tl.mode === "jit" ? "just in time" : "relaxed"}): serve by ${clock(0, serveBy)}; start by ${clock(first, serveBy)}, ${fmt(-first)} before`,
    "",
  ];
  for (const t of tl.tasks) {
    const who = t.load === 100 ? "cook" : t.load > 0 ? `cook ${t.load}%` : "";
    const keep = t.imputedKeep !== undefined ? `  (keeps ≤ ${fmt(t.imputedKeep)}, imputed)` : "";
    L.push(
      `  ${clock(t.start, serveBy).padEnd(5)}–${clock(t.end, serveBy).padEnd(5)}  ${fmt(t.end - t.start).padStart(12)}  ${who.padEnd(8)} ${label(t)}  [${lanesOf(t).join(", ")}]${keep}`,
    );
    for (const a of t.additions ?? [])
      L.push(
        `  ${clock(a.at, serveBy).padEnd(5)}          ${"".padStart(12)}  ${"cook".padEnd(8)} add ${a.from} to ${t.node}`,
      );
  }
  const lanes = [...new Set(tl.tasks.flatMap((t) => t.resources))];
  L.push("", "lanes:");
  for (const lane of lanes) {
    const busy = tl.tasks.filter((t) => t.resources.includes(lane) && t.end > t.start);
    L.push(
      `  ${lane}: ` + busy.map((t) => `${clock(t.start, serveBy)}–${clock(t.end, serveBy)} ${t.node}`).join(" · "),
    );
  }
  L.push(
    "",
    `goals: freshness ${tl.goals.F} (waits as a share of storage life), span ${fmt(tl.goals.S)}, overload ${fmt(tl.goals.O)} above 70% per 20 min`,
  );
  if (tl.issues.length) L.push("", "issues:", ...tl.issues.map((i) => `  ! ${i}`));
  return L.join("\n");
}

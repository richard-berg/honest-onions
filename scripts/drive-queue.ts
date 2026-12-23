// Reviews that Pi mode cannot run stay queued until the Claude driver is back (scripts/drive.sh). The existing
// signals (the review cadence and the needs-review label) remain the source of truth; this file is the visible
// queue the operator and the next Claude session read.
import { readFileSync, writeFileSync } from "node:fs";

export interface QueuedReview {
  /** UTC ISO time the scope was first queued. */
  at: string;
  /** The review_scope text scripts/drive.sh printed: the builds since <sha>, and the failed issues. */
  scope: string;
}

/** Parses a queue file, dropping malformed entries rather than failing the driver loop. */
export function parseQueue(text: string): QueuedReview[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { at, scope } = item as { at?: unknown; scope?: unknown };
    if (typeof at !== "string" || typeof scope !== "string" || scope.trim() === "") return [];
    return [{ at, scope }];
  });
}

/** Adds a scope unless it is already queued. Existing entries keep their original timestamp. */
export function addReview(queue: readonly QueuedReview[], scope: string, at: string): QueuedReview[] {
  const trimmed = scope.trim();
  if (trimmed === "" || queue.some((entry) => entry.scope === trimmed)) return [...queue];
  return [...queue, { at, scope: trimmed }];
}

/** Drops the queued entry with this exact scope, leaving other queued reviews alone. */
export function resolveReview(queue: readonly QueuedReview[], scope: string): QueuedReview[] {
  const trimmed = scope.trim();
  return queue.filter((entry) => entry.scope !== trimmed);
}

export function readQueue(file: string): QueuedReview[] {
  try {
    return parseQueue(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

export function writeQueue(file: string, queue: readonly QueuedReview[]): void {
  writeFileSync(file, `${JSON.stringify(queue, null, 2)}\n`);
}

if (import.meta.main) {
  const [command, file, scope] = process.argv.slice(2);
  if (command === "add" && file !== undefined && scope !== undefined) {
    writeQueue(file, addReview(readQueue(file), scope, new Date().toISOString()));
  } else if (command === "resolve" && file !== undefined && scope !== undefined) {
    writeQueue(file, resolveReview(readQueue(file), scope));
  } else if (command === "clear" && file !== undefined) {
    writeQueue(file, []);
  } else if (command === "list" && file !== undefined) {
    for (const entry of readQueue(file)) process.stdout.write(`${entry.at}  ${entry.scope}\n`);
  } else {
    process.stderr.write(
      "usage: node scripts/drive-queue.ts <add <file> <scope> | resolve <file> <scope> | clear <file> | list <file>>\n",
    );
    process.exit(2);
  }
}

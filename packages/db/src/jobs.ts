// Background jobs (ADR-001: graphile-worker). The app role can only enqueue, through `hon_enqueue_job()`, so a
// job can join the transaction of the change that caused it. The worker logs in as the migrator, which owns
// graphile-worker's schema; a task reads and writes namespaced rows through `withNamespace()` as the app role.
import { sql } from "drizzle-orm";
import { Logger, run, runOnce, type Runner, type TaskList } from "graphile-worker";
import type { Database } from "./tenancy.ts";

/** graphile-worker's schema, pinned so `GRAPHILE_WORKER_SCHEMA` can't move it. */
export const WORKER_SCHEMA = "graphile_worker";

/** A logger that says nothing: errors reject or are recorded on the job. graphile-worker's default uses `console`. */
export const quietLogger = new Logger(() => () => undefined);

/** Every task the worker runs, by name (`area.verb`). */
export const tasks: TaskList = {
  "system.noop": () => Promise.resolve(),
};

/** Adds a job to the queue. Inside a transaction, the job exists exactly when the transaction commits. */
export async function enqueueJob(db: Database, task: string, payload: Record<string, unknown> = {}): Promise<void> {
  await db.execute(sql`select hon_enqueue_job(${task}, ${JSON.stringify(payload)}::jsonb)`);
}

const options = (connectionString: string, taskList: TaskList) => ({
  connectionString,
  schema: WORKER_SCHEMA,
  taskList,
  logger: quietLogger,
});

/** Runs the jobs that are due, then returns. `connectionString` logs in as `hon_migrator`. */
export function runDueJobs(connectionString: string, taskList: TaskList = tasks): Promise<void> {
  return runOnce(options(connectionString, taskList));
}

/** Starts a worker that runs jobs until `stop()`. `connectionString` logs in as `hon_migrator`. */
export function startWorker(connectionString: string, taskList: TaskList = tasks): Promise<Runner> {
  return run(options(connectionString, taskList));
}

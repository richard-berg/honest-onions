// The composition root: the only place the environment is read and the real logger is made.
import { serve } from "@hono/node-server";
import { startWorker } from "@honestonions/db";
import { drizzle } from "drizzle-orm/node-postgres";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { conversionFromEnv } from "./conversion-setup.ts";
import { importTasks } from "./imports.ts";
import { parsePort } from "./server.ts";

const logger = {
  error: (fields: object, message: string) => {
    process.stderr.write(`${JSON.stringify({ level: "error", msg: message, ...fields })}\n`);
  },
};

/** A required environment variable, named in the error when it is missing. */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} must be set`);
  return value;
}

const db = drizzle(required("DATABASE_URL"));
const auth = createAuth({
  db,
  secret: required("BETTER_AUTH_SECRET"),
  baseURL: required("BASE_URL"),
});

// Set in production, where the API also serves the built web client (`pnpm build`).
const webRoot = process.env["WEB_DIST"];
// Without `LLM_CONVERSION_MODEL`, no conversion can be queued, so the app is built without one.
const conversion = conversionFromEnv(process.env, { db, now: () => new Date() });
const app = createApp({
  logger,
  auth,
  db,
  ...(webRoot === undefined || webRoot === "" ? {} : { webRoot }),
  ...(conversion === undefined ? {} : { conversionModel: conversion.model }),
});

// The worker logs in as the migrator to own graphile-worker's schema; its tasks still read and write through
// the app's `db` inside `withNamespace`, so row-level security applies to them too.
const workerUrl = process.env["WORKER_DATABASE_URL"];
const worker =
  workerUrl === undefined || workerUrl === ""
    ? undefined
    : await startWorker(workerUrl, { ...importTasks(db), ...conversion?.tasks });
if (worker === undefined) {
  process.stdout.write(
    `${JSON.stringify({ level: "info", msg: "WORKER_DATABASE_URL is not set: imports and conversions will queue and not run" })}\n`,
  );
}

const server = serve({ fetch: app.fetch, port: parsePort(process.env["PORT"]) }, ({ port }) => {
  process.stdout.write(`${JSON.stringify({ level: "info", msg: "listening", port })}\n`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close();
    if (worker !== undefined) void worker.stop().catch(() => undefined);
  });
}

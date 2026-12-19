// The composition root: the only place the environment is read and the real logger is made.
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { parsePort } from "./server.ts";

const logger = {
  error: (fields: object, message: string) => {
    process.stderr.write(`${JSON.stringify({ level: "error", msg: message, ...fields })}\n`);
  },
};

const server = serve({ fetch: createApp({ logger }).fetch, port: parsePort(process.env["PORT"]) }, ({ port }) => {
  process.stdout.write(`${JSON.stringify({ level: "info", msg: "listening", port })}\n`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close();
  });
}

import { serveStatic } from "@hono/node-server/serve-static";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "./context.ts";

/**
 * Serves the built web client from `root`, so one origin serves both. Any other page path gets
 * `index.html`, for the client's router; `/api` and missing `/assets` stay not-found problems.
 */
export function serveWeb(app: OpenAPIHono<AppEnv>, root: string): void {
  const file = serveStatic<AppEnv>({ root });
  const index = serveStatic<AppEnv>({ root, path: "index.html" });
  const isApi = (path: string) => path === "/api" || path.startsWith("/api/");
  app.get("*", (c, next) => (isApi(c.req.path) ? next() : file(c, next)));
  app.get("*", (c, next) => (isApi(c.req.path) || c.req.path.startsWith("/assets/") ? next() : index(c, next)));
}

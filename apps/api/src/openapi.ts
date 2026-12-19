import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "./context.ts";

/** The OpenAPI 3.1 document for every route registered on `app`. */
export function openApiDocument(app: OpenAPIHono<AppEnv>): ReturnType<OpenAPIHono["getOpenAPI31Document"]> {
  return app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Honest Onions API", version: "1.0.0" } });
}

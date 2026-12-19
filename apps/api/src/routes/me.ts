import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../context.ts";
import { problem, problemResponses } from "../problems.ts";

export const MeSchema = z
  .object({ id: z.string(), email: z.string(), name: z.string() })
  .openapi("Me", { description: "The signed-in user." });

export const getMe = createRoute({
  method: "get",
  path: "/api/v1/me",
  operationId: "getMe",
  tags: ["auth"],
  summary: "Who is signed in",
  description: "The user the auth middleware put on this request's context.",
  responses: {
    200: { description: "The signed-in user.", content: { "application/json": { schema: MeSchema } } },
    ...problemResponses,
  },
});

/**
 * Adds `GET /api/v1/me` and its operation. The path is registered rather than passed to `app.openapi`
 * because a problem response is a plain `Response`, which the typed handler there refuses.
 */
export function registerMe(app: OpenAPIHono<AppEnv>): void {
  app.openAPIRegistry.registerPath(getMe);
  app.get("/api/v1/me", (c) => {
    const user = c.var.ctx.user;
    if (user === undefined) return problem(c, "unauthorized");
    return c.json({ id: user.id, email: user.email, name: user.name });
  });
}

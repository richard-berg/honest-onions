import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Auth } from "./auth.ts";

/** Where the API writes what went wrong. `main.ts` supplies the real one; tests supply a recorder. */
export interface Logger {
  error(fields: Readonly<Record<string, string | number | null>>, message: string): void;
}

/** What a handler knows about the current request, read as `c.var.ctx`. */
export interface RequestContext {
  /** A UUID, also sent as `X-Request-Id` and in every problem's `instance`. */
  readonly requestId: string;
  /** Who is signed in, set by the auth middleware on every `/api/v1` route but health and the document. */
  user?: { id: string; email: string; name: string };
}

/** Everything the app is built from. Nothing is read from module-level state or the environment. */
export interface AppDeps {
  readonly logger: Logger;
  /** Better Auth, when the app has a database. Without it, no `/api/v1` route requires a session. */
  readonly auth?: Auth;
  /** The database, when the app has one; with `auth`, it enables the household routes. */
  readonly db?: NodePgDatabase;
  /** The built web client's folder (`apps/web/dist`), when this process also serves it. */
  readonly webRoot?: string;
  /** The `provider:model` id conversions are queued on; without it, none can be queued. */
  readonly conversionModel?: string;
}

/** The Hono environment of every route. */
export interface AppEnv {
  Variables: { ctx: RequestContext };
}

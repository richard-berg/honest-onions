/** Where the API writes what went wrong. `main.ts` supplies the real one; tests supply a recorder. */
export interface Logger {
  error(fields: Readonly<Record<string, string | number | null>>, message: string): void;
}

/** What a handler knows about the current request, read as `c.var.ctx`. */
export interface RequestContext {
  /** A UUID, also sent as `X-Request-Id` and in every problem's `instance`. */
  readonly requestId: string;
}

/** Everything the app is built from. Nothing is read from module-level state or the environment. */
export interface AppDeps {
  readonly logger: Logger;
}

/** The Hono environment of every route. */
export interface AppEnv {
  Variables: { ctx: RequestContext };
}

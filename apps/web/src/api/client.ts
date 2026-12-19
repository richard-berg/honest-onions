import createClient, { type Client, type ClientOptions } from "openapi-fetch";
import type { AuthPaths } from "./auth-paths.ts";
import type { components, paths } from "./schema.ts";

export type ApiClient = Client<paths & AuthPaths>;
export type Schemas = components["schemas"];

/** A typed client for this origin's API. Tests pass their own `fetch`. */
export function createApiClient(fetch?: ClientOptions["fetch"]): ApiClient {
  return createClient<paths & AuthPaths>({
    baseUrl: globalThis.location.origin,
    ...(fetch === undefined ? {} : { fetch }),
  });
}

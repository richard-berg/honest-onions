// Better Auth's routes are not in the OpenAPI document, so the calls the client makes are typed here.

/** A POST that takes a JSON body; only the response's status is read. */
interface AuthPost<Body> {
  parameters: { query?: never; header?: never; path?: never; cookie?: never };
  get?: never;
  put?: never;
  post: {
    parameters: { query?: never; header?: never; path?: never; cookie?: never };
    requestBody: { content: { "application/json": Body } };
    responses: { 200: { headers: Record<string, unknown>; content: { "application/json": unknown } } };
  };
  delete?: never;
  options?: never;
  head?: never;
  patch?: never;
  trace?: never;
}

export interface AuthPaths {
  "/api/auth/sign-in/email": AuthPost<{ email: string; password: string }>;
  "/api/auth/sign-up/email": AuthPost<{ name: string; email: string; password: string; invite: string }>;
  "/api/auth/sign-out": AuthPost<Record<string, never>>;
}

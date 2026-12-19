import { drizzle } from "drizzle-orm/node-postgres";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { openApiDocument } from "./openapi.ts";

/** The document for every route the API can have, as in production. The pool is lazy: nothing connects. */
export function fullDocument(): ReturnType<typeof openApiDocument> {
  const db = drizzle("postgres://unused@localhost:1/unused");
  const auth = createAuth({ db, secret: "only-for-generating-the-document-0000", baseURL: "http://localhost" });
  return openApiDocument(createApp({ logger: { error: () => undefined }, auth, db }));
}

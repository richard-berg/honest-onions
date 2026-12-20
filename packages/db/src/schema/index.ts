// Every table of the database, for Drizzle Kit (`pnpm --filter @honestonions/db db:generate`). A table that
// belongs to a namespace uses `namespaceId()` and `tenantPolicy()` from ../tenancy.ts, and its migration also
// FORCEs row-level security.
export * from "./auth.ts";
export * from "./conversions.ts";
export * from "./cooks.ts";
export * from "./grocery.ts";
export * from "./household.ts";
export * from "./imports.ts";
export * from "./llm.ts";
export * from "./objects.ts";

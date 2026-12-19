// Every table of the database, for Drizzle Kit (`pnpm --filter @honestonions/db db:generate`). None yet: #148
// adds Better Auth's and #152 the object store's. A table that belongs to a namespace uses
// `namespaceId()` and `tenantPolicy()` from ../tenancy.ts, and its migration also FORCEs row-level security.
export {};

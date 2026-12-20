// A household's conversion jobs: one queued row per L0 recipe it asks to turn into a draft L2 Version, and what
// the conversion pipeline did with it (ADR-006). Every row is namespaced and row-level secured.
import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { namespaceId, tenantPolicy } from "../tenancy.ts";
import { namespace } from "./household.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What a conversion is doing: queued, being run, finished, or stopped with an error. The database allows no other. */
export const CONVERSION_STATUSES = ["queued", "running", "done", "failed"] as const;

/** One reply that failed the pipeline's checks: the stage it answered, and the problems it had. */
export interface ConversionFailure {
  readonly stage: "build" | "infer";
  readonly problems: readonly string[];
}

/** One conversion: the recipe it reads, the model it asks, and the draft Version it stored. */
export const conversions = pgTable(
  "conversions",
  {
    namespaceId: namespaceId().references(() => namespace.id),
    id: uuid("id").notNull().defaultRandom(),
    ref: text("ref").notNull(),
    model: text("model").notNull(),
    status: text("status", { enum: CONVERSION_STATUSES }).notNull(),
    draft: text("draft"),
    error: text("error"),
    warnings: jsonb("warnings")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    failures: jsonb("failures")
      .$type<ConversionFailure[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.namespaceId, table.id] }),
    check("conversions_status", sql`${table.status} in ('queued', 'running', 'done', 'failed')`),
    tenantPolicy(),
  ],
);

// A household's Cooks: one run of a recipe's Version, at the params and choices it started with and for the
// serve-by time it was planned for, with the timeline computed once at creation; and the events the cook
// records as it happens. Both tables are namespaced and row-level secured.
import { sql } from "drizzle-orm";
import { check, foreignKey, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { namespaceId, tenantPolicy } from "../tenancy.ts";
import { namespace } from "./household.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** How a Cook works back from its serve-by time: just in time, or relaxed. The database allows no other. */
export const COOK_MODES = ["jit", "relaxed"] as const;

/** What a cook records: a step starting or finishing, a timer starting or stopping, a note, or a deviation. */
export const COOK_EVENT_TYPES = ["step-start", "step-done", "timer-start", "timer-stop", "note", "deviation"] as const;

/**
 * One run of a recipe: the Version it started from (never the ref, which moves on), the ref's name, the params
 * and choices it was started at, its serve-by time and mode, the kitchen, and `schedule()`'s timeline.
 */
export const cooks = pgTable(
  "cooks",
  {
    namespaceId: namespaceId().references(() => namespace.id),
    id: uuid("id").notNull().defaultRandom(),
    ref: text("ref").notNull(),
    version: text("version").notNull(),
    params: jsonb("params").$type<Record<string, string>>().notNull(),
    choose: jsonb("choose").$type<Record<string, string>>().notNull(),
    serveBy: at("serve_by").notNull(),
    mode: text("mode", { enum: COOK_MODES }).notNull(),
    kitchen: text("kitchen").notNull(),
    timeline: jsonb("timeline").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.namespaceId, table.id] }),
    check("cooks_mode", sql`${table.mode} in ('jit', 'relaxed')`),
    tenantPolicy(),
  ],
);

/** One thing that happened during a Cook, at a time, on one of its nodes when the type names a step or a timer. */
export const cookEvents = pgTable(
  "cook_events",
  {
    namespaceId: namespaceId(),
    id: uuid("id").notNull().defaultRandom(),
    cookId: uuid("cook_id").notNull(),
    type: text("type", { enum: COOK_EVENT_TYPES }).notNull(),
    node: text("node"),
    text: text("text"),
    at: at("at").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.namespaceId, table.id] }),
    foreignKey({ columns: [table.namespaceId, table.cookId], foreignColumns: [cooks.namespaceId, cooks.id] }),
    check(
      "cook_events_type",
      sql`${table.type} in ('step-start', 'step-done', 'timer-start', 'timer-stop', 'note', 'deviation')`,
    ),
    tenantPolicy(),
  ],
);

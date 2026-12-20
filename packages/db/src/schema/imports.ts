// A household's imported recipes: the Products an import made, the private source text behind each, and the
// import itself, which a background job runs (ADR-006). Every table is namespaced and row-level secured.
import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { namespaceId, tenantPolicy } from "../tenancy.ts";
import { namespace } from "./household.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What an import is doing: queued, being run, finished, or stopped with an error. The database allows no other. */
export const IMPORT_STATUSES = ["queued", "running", "done", "failed"] as const;

/** One recipe an import couldn't convert: its place in the archive, its name when it had one, and why. */
export interface ImportFailure {
  readonly index: number;
  readonly name?: string;
  readonly reason: string;
}

/** One recipe an import added: the ref that now names it, and its title. */
export interface ImportRecipe {
  readonly ref: string;
  readonly title: string;
}

/** A Product an import made, keyed by its id; the body is the bundle's Product. */
export const products = pgTable(
  "products",
  {
    namespaceId: namespaceId().references(() => namespace.id),
    id: text("id").notNull(),
    body: jsonb("body").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.namespaceId, table.id] }), tenantPolicy()],
);

/**
 * The private source text behind an imported recipe: its `id` is `src-<stem>`, `ref` the recipe's head, and
 * `paprikaUid` the Paprika uid it came from (unique per namespace, so an import can't add the same one twice).
 */
export const sources = pgTable(
  "sources",
  {
    namespaceId: namespaceId().references(() => namespace.id),
    id: text("id").notNull(),
    ref: text("ref").notNull(),
    paprikaUid: text("paprika_uid"),
    body: jsonb("body").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.namespaceId, table.id] }),
    unique("sources_namespace_paprika_uid").on(table.namespaceId, table.paprikaUid),
    tenantPolicy(),
  ],
);

/** One upload: its archive until the job finishes, and what the job did with it. */
export const imports = pgTable(
  "imports",
  {
    namespaceId: namespaceId().references(() => namespace.id),
    id: uuid("id").notNull().defaultRandom(),
    status: text("status", { enum: IMPORT_STATUSES }).notNull(),
    archive: text("archive"),
    total: integer("total"),
    imported: integer("imported").notNull().default(0),
    duplicates: integer("duplicates").notNull().default(0),
    failures: jsonb("failures")
      .$type<ImportFailure[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    recipes: jsonb("recipes")
      .$type<ImportRecipe[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    error: text("error"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.namespaceId, table.id] }),
    check("imports_status", sql`${table.status} in ('queued', 'running', 'done', 'failed')`),
    tenantPolicy(),
  ],
);

// A household's one grocery list: a line per Product a recipe's shopping list needs, plus free-text items
// anyone added. An item's amounts are never stored: they are recomputed from the recipes that added it. The
// table is namespaced and row-level secured, and its migration FORCEs row-level security.
import { sql } from "drizzle-orm";
import { boolean, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { namespaceId, tenantPolicy } from "../tenancy.ts";
import { namespace } from "./household.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * One recipe that added an item: the ref it was added by, the Version that ref named then (never the ref,
 * which moves on), and the params and choices it was added at. The same recipe added twice is two entries.
 */
export interface GrocerySource {
  readonly ref: string;
  readonly version: string;
  readonly params: Readonly<Record<string, string>>;
  readonly choose: Readonly<Record<string, string>>;
}

/**
 * One line of a household's grocery list: the Product it buys (null for a manual item), the words shown for
 * it, whether it has been ticked off, and the recipes that added it. Manual items have no source.
 */
export const groceryItems = pgTable(
  "grocery_items",
  {
    namespaceId: namespaceId().references(() => namespace.id),
    id: uuid("id").notNull().defaultRandom(),
    product: text("product"),
    text: text("text").notNull(),
    checked: boolean("checked").notNull().default(false),
    source: jsonb("source")
      .$type<GrocerySource[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.namespaceId, table.id] }), tenantPolicy()],
);

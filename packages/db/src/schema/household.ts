// A household is a namespace with a name and members (ADR-001): its id is the namespace's, so everything it
// owns hangs off one tenant. `member` has no row-level security, like `session`: it is how a request finds
// its namespace, and app code filters by `household_id`.
import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { namespaceId, tenantPolicy } from "../tenancy.ts";
import { user } from "./auth.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What a member may do: an owner invites, a cook does not. The database allows no other role. */
export const MEMBER_ROLES = ["owner", "cook"] as const;

/** A tenant of the database, named by `kind` (`"household"` for now). Not row-level secured: it is the namespace. */
export const namespace = pgTable("namespace", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** A household, whose primary key is its namespace's id, so its rows and the household share one tenant. */
export const household = pgTable(
  "household",
  {
    namespaceId: namespaceId()
      .primaryKey()
      .references(() => namespace.id),
    name: text("name").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  () => [tenantPolicy()],
);

/** One household per user in M0: `user_id` is the primary key. */
export const member = pgTable(
  "member",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    householdId: uuid("household_id")
      .notNull()
      .references(() => namespace.id),
    role: text("role", { enum: MEMBER_ROLES }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [check("member_role", sql`${table.role} in ('owner', 'cook')`)],
);

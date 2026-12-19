// Better Auth's core tables (the keys are its field names; don't rename them), and sign-up invites. Users are
// not namespaced: one signs in before any namespace is known.
import { boolean, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { MEMBER_ROLES, namespace } from "./household.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });
const stamps = () => ({
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  ...stamps(),
});

const userId = () =>
  text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" });

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    token: text("token").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...stamps(),
  },
  (table) => [index("session_user_id").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    ...stamps(),
  },
  (table) => [index("account_user_id").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    ...stamps(),
  },
  (table) => [index("verification_identifier").on(table.identifier)],
);

/**
 * A single-use sign-up invite. Only the SHA-256 (hex) of the token is stored. An invite with a
 * `household_id` joins the new member to that household, with `role`; one without joins none.
 */
export const invite = pgTable("invite", {
  tokenHash: text("token_hash").primaryKey(),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
  createdAt: at("created_at").notNull().defaultNow(),
  householdId: uuid("household_id").references(() => namespace.id),
  role: text("role", { enum: MEMBER_ROLES }).notNull().default("cook"),
});

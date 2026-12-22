-- recipe-graph/1.0 (#404) replaced the 0.x format: stored 0.x Versions no longer read, and their ids don't carry
-- over. Everything stored was a raw L0 import, so it is wiped, not migrated (operator, 2026-12-22). Accounts,
-- households, and LLM usage stay. TRUNCATE, because these tables FORCE row-level security and a DELETE by the
-- migrator would match no rows.
TRUNCATE "cook_events", "cooks", "grocery_items", "conversions", "imports", "sources", "products", "refs", "objects";

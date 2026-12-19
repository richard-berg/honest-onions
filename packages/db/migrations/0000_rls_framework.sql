-- Row-level security framework. bootstrapRoles() runs first: this names hon_app and hon_migrator.
-- The tenant of the current transaction, or NULL when none is set, so every tenant_isolation policy fails
-- closed. A custom setting that was once set reads as '' afterward; nullif() turns that into NULL too.
CREATE FUNCTION hon_namespace_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('hon.namespace_id', true), '')::uuid $$;
--> statement-breakpoint
-- Tables the migrator creates are readable and writable by the app role, and nothing more: never TRUNCATE
-- (which ignores RLS), REFERENCES, or TRIGGER.
ALTER DEFAULT PRIVILEGES FOR ROLE hon_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hon_app;

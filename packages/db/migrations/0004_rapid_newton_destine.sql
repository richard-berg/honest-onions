CREATE TABLE "objects" (
	"namespace_id" uuid NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "objects_namespace_id_id_pk" PRIMARY KEY("namespace_id","id"),
	CONSTRAINT "objects_kind" CHECK ("objects"."kind" in ('version'))
);
--> statement-breakpoint
ALTER TABLE "objects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "refs" (
	"namespace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"target" text NOT NULL,
	"seq" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refs_namespace_id_name_pk" PRIMARY KEY("namespace_id","name")
);
--> statement-breakpoint
ALTER TABLE "refs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "objects" ADD CONSTRAINT "objects_namespace_id_namespace_id_fk" FOREIGN KEY ("namespace_id") REFERENCES "public"."namespace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refs" ADD CONSTRAINT "refs_namespace_id_target_objects_namespace_id_id_fk" FOREIGN KEY ("namespace_id","target") REFERENCES "public"."objects"("namespace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "objects" AS PERMISSIVE FOR ALL TO public USING (namespace_id = hon_namespace_id()) WITH CHECK (namespace_id = hon_namespace_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "refs" AS PERMISSIVE FOR ALL TO public USING (namespace_id = hon_namespace_id()) WITH CHECK (namespace_id = hon_namespace_id());
--> statement-breakpoint
ALTER TABLE "objects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "refs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Objects are immutable: the app reads and inserts them, and can never change or delete one.
REVOKE UPDATE, DELETE ON "objects" FROM hon_app;
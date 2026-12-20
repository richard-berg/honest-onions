CREATE TABLE "cook_events" (
	"namespace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"cook_id" uuid NOT NULL,
	"type" text NOT NULL,
	"node" text,
	"text" text,
	"at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cook_events_namespace_id_id_pk" PRIMARY KEY("namespace_id","id"),
	CONSTRAINT "cook_events_type" CHECK ("cook_events"."type" in ('step-start', 'step-done', 'timer-start', 'timer-stop', 'note', 'deviation'))
);
--> statement-breakpoint
ALTER TABLE "cook_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cooks" (
	"namespace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"version" text NOT NULL,
	"params" jsonb NOT NULL,
	"choose" jsonb NOT NULL,
	"serve_by" timestamp with time zone NOT NULL,
	"mode" text NOT NULL,
	"kitchen" text NOT NULL,
	"timeline" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cooks_namespace_id_id_pk" PRIMARY KEY("namespace_id","id"),
	CONSTRAINT "cooks_mode" CHECK ("cooks"."mode" in ('jit', 'relaxed'))
);
--> statement-breakpoint
ALTER TABLE "cooks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cook_events" ADD CONSTRAINT "cook_events_namespace_id_cook_id_cooks_namespace_id_id_fk" FOREIGN KEY ("namespace_id","cook_id") REFERENCES "public"."cooks"("namespace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooks" ADD CONSTRAINT "cooks_namespace_id_namespace_id_fk" FOREIGN KEY ("namespace_id") REFERENCES "public"."namespace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "cook_events" AS PERMISSIVE FOR ALL TO public USING (namespace_id = hon_namespace_id()) WITH CHECK (namespace_id = hon_namespace_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "cooks" AS PERMISSIVE FOR ALL TO public USING (namespace_id = hon_namespace_id()) WITH CHECK (namespace_id = hon_namespace_id());
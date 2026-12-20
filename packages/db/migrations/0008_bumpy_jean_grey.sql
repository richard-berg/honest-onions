CREATE TABLE "grocery_items" (
	"namespace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"product" text,
	"text" text NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"source" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grocery_items_namespace_id_id_pk" PRIMARY KEY("namespace_id","id")
);
--> statement-breakpoint
ALTER TABLE "grocery_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "grocery_items" ADD CONSTRAINT "grocery_items_namespace_id_namespace_id_fk" FOREIGN KEY ("namespace_id") REFERENCES "public"."namespace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "grocery_items" AS PERMISSIVE FOR ALL TO public USING (namespace_id = hon_namespace_id()) WITH CHECK (namespace_id = hon_namespace_id());
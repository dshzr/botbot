CREATE TABLE "connector_tools" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"input_schema" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"method" text,
	"url_template" text,
	"headers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"body_template" jsonb,
	"timeout_ms" integer DEFAULT 10000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_tools_name_check" CHECK ("connector_tools"."name" collate "C" ~ '^[a-z0-9_]{1,48}$'),
	CONSTRAINT "connector_tools_timeout_check" CHECK ("connector_tools"."timeout_ms" between 1000 and 30000),
	CONSTRAINT "connector_tools_method_check" CHECK ("connector_tools"."method" is null or "connector_tools"."method" in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE'))
);
--> statement-breakpoint
CREATE TABLE "connectors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"allowed_hosts" text[] DEFAULT '{}'::text[] NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets_encrypted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets_preview" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connectors_kind_check" CHECK ("connectors"."kind" in ('http', 'mcp')),
	CONSTRAINT "connectors_status_check" CHECK ("connectors"."status" in ('unknown', 'ok', 'error'))
);
--> statement-breakpoint
ALTER TABLE "connector_tools" ADD CONSTRAINT "connector_tools_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_tools" ADD CONSTRAINT "connector_tools_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_tools_connector_name_unique" ON "connector_tools" USING btree ("connector_id","name");--> statement-breakpoint
CREATE INDEX "connector_tools_workspace_id_idx" ON "connector_tools" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "connectors_workspace_id_idx" ON "connectors" USING btree ("workspace_id");
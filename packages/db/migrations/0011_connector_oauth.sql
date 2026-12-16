CREATE TABLE "connector_oauth_clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_encrypted" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connector_oauth_states" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"connector_id" uuid NOT NULL,
	"data_encrypted" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connectors" DROP CONSTRAINT "connectors_status_check";--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "catalog_id" text;--> statement-breakpoint
ALTER TABLE "connector_oauth_clients" ADD CONSTRAINT "connector_oauth_clients_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_oauth_states" ADD CONSTRAINT "connector_oauth_states_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_oauth_states" ADD CONSTRAINT "connector_oauth_states_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_oauth_clients_unique" ON "connector_oauth_clients" USING btree ("workspace_id","issuer","redirect_uri");--> statement-breakpoint
CREATE INDEX "connector_oauth_states_connector_idx" ON "connector_oauth_states" USING btree ("connector_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connectors_workspace_catalog_unique" ON "connectors" USING btree ("workspace_id","catalog_id") WHERE "connectors"."catalog_id" is not null;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_status_check" CHECK ("connectors"."status" in ('unknown', 'ok', 'error', 'pending'));
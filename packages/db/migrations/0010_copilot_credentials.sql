CREATE TABLE "copilot_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"parent_id" uuid,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "copilot_credentials" ADD CONSTRAINT "copilot_credentials_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "copilot_credentials" ADD CONSTRAINT "copilot_credentials_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "copilot_credentials" ADD CONSTRAINT "copilot_credentials_parent_id_copilot_credentials_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."copilot_credentials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "copilot_credentials_hash_unique" ON "copilot_credentials" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "copilot_credentials_active_unique" ON "copilot_credentials" USING btree ("workspace_id","user_id") WHERE "copilot_credentials"."kind" = 'copilot' and "copilot_credentials"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "copilot_credentials_parent_id_idx" ON "copilot_credentials" USING btree ("parent_id");
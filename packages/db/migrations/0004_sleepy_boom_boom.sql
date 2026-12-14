ALTER TABLE "ai_providers" ADD COLUMN "risk_acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "billing" text DEFAULT 'api' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_providers_subscription_unique" ON "ai_providers" USING btree ("workspace_id","kind") WHERE "ai_providers"."kind" in ('claude_subscription', 'chatgpt_subscription');
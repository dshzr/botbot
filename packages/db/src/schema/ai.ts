import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { workspaces } from "./workspaces.ts";

export const PROVIDER_KINDS = [
  "openrouter",
  "anthropic",
  "openai",
  "google",
  "openai_compatible",
  "claude_subscription",
  "chatgpt_subscription",
  "fake",
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** Assinaturas: sem segredo nem `baseUrl`, no máximo um de cada por workspace. */
export const SUBSCRIPTION_KINDS = ["claude_subscription", "chatgpt_subscription"] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

export const PROVIDER_STATUSES = ["unknown", "ok", "error"] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export const aiProviders = pgTable(
  "ai_providers",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: PROVIDER_KINDS }).notNull(),
    name: text("name").notNull(),
    baseUrl: text("base_url"),
    secretEnc: text("secret_enc"),
    secretLast4: text("secret_last4"),
    status: text("status", { enum: PROVIDER_STATUSES }).notNull().default("unknown"),
    lastError: text("last_error"),
    /** Quando a pessoa confirmou o aviso de risco da assinatura. */
    riskAcknowledgedAt: timestamp("risk_acknowledged_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ai_providers_workspace_id_idx").on(t.workspaceId),
    uniqueIndex("ai_providers_subscription_unique")
      .on(t.workspaceId, t.kind)
      .where(sql`${t.kind} in ('claude_subscription', 'chatgpt_subscription')`),
  ],
);

export const aiModelsCache = pgTable(
  "ai_models_cache",
  {
    providerId: uuid("provider_id")
      .primaryKey()
      .references(() => aiProviders.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    models: jsonb("models").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_models_cache_workspace_id_idx").on(t.workspaceId)],
);

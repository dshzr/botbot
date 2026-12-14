import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { workspaces } from "./workspaces.ts";

export const PROVIDER_KINDS = [
  "openrouter",
  "anthropic",
  "openai",
  "google",
  "openai_compatible",
  "fake",
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_providers_workspace_id_idx").on(t.workspaceId)],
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

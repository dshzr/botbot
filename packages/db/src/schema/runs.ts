import {
  type AnyPgColumn,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { attendants, attendantVersions } from "./attendants.ts";
import { conversations } from "./conversations.ts";
import { workspaces } from "./workspaces.ts";

export const RUN_STATUSES = ["ok", "error", "fallback"] as const;

export const RUN_BILLINGS = ["api", "subscription"] as const;

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    attendantId: uuid("attendant_id")
      .notNull()
      .references(() => attendants.id, { onDelete: "cascade" }),
    attendantVersionId: uuid("attendant_version_id")
      .notNull()
      .references(() => attendantVersions.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references((): AnyPgColumn => conversations.id, {
      onDelete: "set null",
    }),
    providerKind: text("provider_kind").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: numeric("cost_usd"),
    billing: text("billing", { enum: RUN_BILLINGS }).notNull().default("api"),
    durationMs: integer("duration_ms").notNull(),
    status: text("status", { enum: RUN_STATUSES }).notNull(),
    error: text("error"),
    /** Turno cancelado antes de responder (ex.: `conversa_com_humano`, `limite_por_hora`). */
    skippedReason: text("skipped_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_runs_workspace_id_idx").on(t.workspaceId),
    index("agent_runs_attendant_id_idx").on(t.attendantId),
    index("agent_runs_conversation_id_idx").on(t.conversationId),
  ],
);

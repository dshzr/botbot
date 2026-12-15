import {
  type AnyPgColumn,
  index,
  integer,
  jsonb,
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

/**
 * Passo do turno como fica gravado (ruling R-AF): o passo do `runTurn` saneado. Entrada, saída e
 * erro viram texto (JSON quando era objeto), sem segredo e cortados em 2000 caracteres
 * (`…[cortado]`); no máximo 50 passos por execução.
 */
export type RunStep = {
  type: "tool_call";
  name: string;
  input: string | null;
  output: string | null;
  error: string | null;
  /** Duração em ms (inteiro). */
  ms: number;
  /** Resultado reaproveitado de uma tentativa anterior do turno (a ferramenta não rodou de novo). */
  reused?: boolean;
};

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
    /** Passos do turno (ferramentas). `null`: execução sem turno ou anterior a esta coluna. */
    steps: jsonb("steps").$type<RunStep[]>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_runs_workspace_id_idx").on(t.workspaceId),
    index("agent_runs_attendant_id_idx").on(t.attendantId),
    index("agent_runs_conversation_id_idx").on(t.conversationId),
  ],
);

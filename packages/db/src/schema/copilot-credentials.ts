import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { user } from "./auth.ts";
import { workspaces } from "./workspaces.ts";

export const COPILOT_CREDENTIAL_KINDS = ["copilot", "turno"] as const;
export type CopilotCredentialKind = (typeof COPILOT_CREDENTIAL_KINDS)[number];

/**
 * Credencial interna do MCP do Botbot (P8-12). Só o hash sha256 (hex) fica no banco.
 *
 * - `copilot`: a ativação do Copiloto pelo dono (uma ativa por usuário e workspace). Seu valor
 *   é descartado na criação: ela não autentica nada sozinha, só autoriza emitir `turno`.
 * - `turno`: credencial curta de um turno, emitida pelo runtime e entregue ao provedor que fala
 *   MCP; vale só enquanto não vence, não é revogada e a ativação (`parentId`) segue ativa.
 */
export const copilotCredentials = pgTable(
  "copilot_credentials",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: COPILOT_CREDENTIAL_KINDS }).notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => copilotCredentials.id, {
      onDelete: "cascade",
    }),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("copilot_credentials_hash_unique").on(t.tokenHash),
    uniqueIndex("copilot_credentials_active_unique")
      .on(t.workspaceId, t.userId)
      .where(sql`${t.kind} = 'copilot' and ${t.revokedAt} is null`),
    index("copilot_credentials_parent_id_idx").on(t.parentId),
  ],
);

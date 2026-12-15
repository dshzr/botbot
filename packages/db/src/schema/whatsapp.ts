import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { inboxes } from "./inboxes.ts";
import { workspaces } from "./workspaces.ts";

/**
 * Estado de autenticação do Baileys por caixa (chave/valor). `key` é `creds` para as credenciais
 * e `<tipo>:<id>` para as chaves do Signal (inclui o mapeamento LID ↔ número, tipo `lid-mapping`).
 * `value_encrypted` é o JSON do valor cifrado com AES-256-GCM (`encryptSecret`). Logout apaga
 * todas as linhas da caixa.
 */
export const whatsappAuth = pgTable(
  "whatsapp_auth",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    inboxId: uuid("inbox_id")
      .notNull()
      .references(() => inboxes.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    valueEncrypted: text("value_encrypted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("whatsapp_auth_inbox_key_unique").on(t.inboxId, t.key),
    index("whatsapp_auth_workspace_id_idx").on(t.workspaceId),
  ],
);

/** Chave das credenciais: a caixa "tem sessão" quando esta linha existe. */
export const WHATSAPP_CREDS_KEY = "creds";

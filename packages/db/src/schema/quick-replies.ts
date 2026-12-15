import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { workspaces } from "./workspaces.ts";

/** Respostas rápidas (`/atalho` na tela de Conversas); `text` aceita `{{nome}}` e `{{nome_completo}}`. */
export const quickReplies = pgTable(
  "quick_replies",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    shortcut: text("shortcut").notNull(),
    title: text("title").notNull(),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("quick_replies_workspace_id_idx").on(t.workspaceId),
    uniqueIndex("quick_replies_workspace_shortcut_unique").on(t.workspaceId, t.shortcut),
  ],
);

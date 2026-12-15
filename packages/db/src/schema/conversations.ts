import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { attendants } from "./attendants.ts";
import { inboxes } from "./inboxes.ts";
import { mediaObjects } from "./media.ts";
import { agentRuns } from "./runs.ts";
import { workspaces } from "./workspaces.ts";

export const CONVERSATION_STATES = ["bot", "humano", "encerrada"] as const;
export type ConversationState = (typeof CONVERSATION_STATES)[number];

export const MESSAGE_FROM = ["contact", "bot", "human"] as const;
export type MessageFrom = (typeof MESSAGE_FROM)[number];

export const MESSAGE_DIRECTIONS = ["in", "out"] as const;
export const MESSAGE_AUTHORS = ["contact", "bot", "human", "system"] as const;
export type MessageAuthor = (typeof MESSAGE_AUTHORS)[number];
export const MESSAGE_KINDS = ["text", "image", "audio", "document"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
/**
 * `aguardando_limite`: o limite de envios por hora da caixa (WhatsApp) está cheio; a mensagem
 * espera na fila e sai quando abrir vaga (não é descartada).
 * `cancelada`: barrada de propósito pelas regras de envio (conversa com humano, encerrada, limite
 * por hora…); `send_error` guarda o motivo e a tela não oferece "Tentar de novo". A coluna é `text`
 * sem CHECK: o valor novo não precisa de migration.
 */
export const SEND_STATUSES = [
  "pendente",
  "aguardando_limite",
  "enviada",
  "erro",
  "cancelada",
] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];

/** Contato de uma caixa (visitante do widget, número do WhatsApp…), pelo id externo do canal. */
export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    inboxId: uuid("inbox_id")
      .notNull()
      .references(() => inboxes.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    name: text("name"),
    phone: text("phone"),
    notes: text("notes").notNull().default(""),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("contacts_workspace_id_idx").on(t.workspaceId),
    uniqueIndex("contacts_inbox_external_unique").on(t.inboxId, t.externalId),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    inboxId: uuid("inbox_id")
      .notNull()
      .references(() => inboxes.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    attendantId: uuid("attendant_id").references(() => attendants.id, { onDelete: "set null" }),
    state: text("state", { enum: CONVERSATION_STATES }).notNull().default("bot"),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageFrom: text("last_message_from", { enum: MESSAGE_FROM }).notNull().default("contact"),
    /** Respostas "não sei" seguidas do bot (gatilho `afterUnknownAnswers`). */
    unknownStreak: integer("unknown_streak").notNull().default(0),
    outOfHoursSentAt: timestamp("out_of_hours_sent_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    handoffReason: text("handoff_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("conversations_workspace_activity_idx").on(t.workspaceId, t.lastActivityAt.desc()),
    index("conversations_workspace_state_idx").on(t.workspaceId, t.state),
    index("conversations_inbox_id_idx").on(t.inboxId),
    // No máximo uma conversa aberta por contato (dois webhooks ao mesmo tempo não abrem duas).
    uniqueIndex("conversations_open_per_contact_unique")
      .on(t.contactId)
      .where(sql`${t.state} <> 'encerrada'`),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    inboxId: uuid("inbox_id")
      .notNull()
      .references(() => inboxes.id, { onDelete: "cascade" }),
    direction: text("direction", { enum: MESSAGE_DIRECTIONS }).notNull(),
    author: text("author", { enum: MESSAGE_AUTHORS }).notNull(),
    kind: text("kind", { enum: MESSAGE_KINDS }).notNull().default("text"),
    text: text("text").notNull().default(""),
    mediaId: uuid("media_id").references(() => mediaObjects.id, { onDelete: "set null" }),
    externalId: text("external_id"),
    sendStatus: text("send_status", { enum: SEND_STATUSES }),
    sendError: text("send_error"),
    agentRunId: uuid("agent_run_id").references((): AnyPgColumn => agentRuns.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("messages_workspace_id_idx").on(t.workspaceId),
    index("messages_conversation_id_idx").on(t.conversationId, t.id),
    // Idempotência: a mesma mensagem do canal entra uma vez só.
    uniqueIndex("messages_inbox_external_unique")
      .on(t.inboxId, t.externalId)
      .where(sql`${t.externalId} is not null`),
  ],
);

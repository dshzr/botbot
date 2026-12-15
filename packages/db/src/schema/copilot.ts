import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { aiProviders } from "./ai.ts";
import { user } from "./auth.ts";
import { workspaces } from "./workspaces.ts";

/** Copiloto do dono (Plano 8): fios, mensagens, passos (cartões de ação) e pendências. */

export const ASSISTANT_ROLES = ["dono", "copiloto", "sistema"] as const;
export type AssistantRole = (typeof ASSISTANT_ROLES)[number];

export const ASSISTANT_STEP_STATUSES = ["rodando", "ok", "erro", "cancelado"] as const;
export type AssistantStepStatus = (typeof ASSISTANT_STEP_STATUSES)[number];

export const ASSISTANT_PENDING_KINDS = ["confirmacao", "pergunta", "segredo"] as const;
export type AssistantPendingKind = (typeof ASSISTANT_PENDING_KINDS)[number];

export const ASSISTANT_PENDING_STATUSES = ["aberta", "resolvida", "cancelada"] as const;
export type AssistantPendingStatus = (typeof ASSISTANT_PENDING_STATUSES)[number];

/**
 * Anexo de uma mensagem do dono. `text` é o texto extraído (dado não confiável), usado só para
 * montar o contexto do modelo; a API nunca o devolve.
 */
export type AssistantAttachment = {
  name: string;
  mediaType: string;
  size: number;
  chars: number;
  text: string;
};

export const assistantThreads = pgTable(
  "assistant_threads",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Último provedor/modelo usado (as respostas a pendências retomam com eles). */
    providerId: uuid("provider_id").references(() => aiProviders.id, { onDelete: "set null" }),
    model: text("model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("assistant_threads_workspace_idx").on(t.workspaceId, t.updatedAt)],
);

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    role: text("role", { enum: ASSISTANT_ROLES }).notNull(),
    text: text("text").notNull().default(""),
    attachments: jsonb("attachments").$type<AssistantAttachment[]>().notNull().default([]),
    /** Ordem estável dentro do fio (o relógio pode repetir). */
    seq: integer("seq").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("assistant_messages_thread_idx").on(t.threadId, t.seq)],
);

export const assistantSteps = pgTable(
  "assistant_steps",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => assistantMessages.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    title: text("title").notNull(),
    status: text("status", { enum: ASSISTANT_STEP_STATUSES }).notNull(),
    link: text("link"),
    summary: text("summary").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("assistant_steps_message_idx").on(t.messageId, t.createdAt)],
);

/**
 * Pendência que pausa o turno: confirmação de ação (`tool` + `args` para executar ao confirmar),
 * pergunta ao dono ou pedido de segredo (só o nome; o valor vai direto ao conector).
 */
export const assistantPending = pgTable(
  "assistant_pending",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => assistantThreads.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => assistantMessages.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ASSISTANT_PENDING_KINDS }).notNull(),
    tool: text("tool"),
    args: jsonb("args").$type<Record<string, unknown>>(),
    /** O que o painel mostra: efeito, pergunta e opções, ou conector/nome/rótulo do segredo. */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status", { enum: ASSISTANT_PENDING_STATUSES }).notNull().default("aberta"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("assistant_pending_thread_idx").on(t.threadId, t.status)],
);

import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { attendants } from "./attendants.ts";
import { workspaces } from "./workspaces.ts";

export const INBOX_CHANNELS = ["widget", "pagina_publica", "whatsapp_qr"] as const;
export type InboxChannel = (typeof INBOX_CHANNELS)[number];

export const INBOX_MODES = ["bot", "bot_fora_do_horario", "humano"] as const;
export type InboxMode = (typeof INBOX_MODES)[number];

export const INBOX_STATUSES = ["ativa", "encerrada"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

/** Faixa `HH:MM`–`HH:MM` no fuso do workspace. */
export type ScheduleRange = { start: string; end: string };
/** Horário da caixa: dia da semana (0 = domingo … 6 = sábado) → faixas. Dia sem faixa = fechado. */
export type InboxSchedule = { days: Partial<Record<0 | 1 | 2 | 3 | 4 | 5 | 6, ScheduleRange[]>> };

export const WHATSAPP_STATUSES = [
  "aguardando_leitura",
  "conectado",
  "reconectando",
  "desconectado",
  "banido",
] as const;
export type WhatsappStatus = (typeof WHATSAPP_STATUSES)[number];

export const WHATSAPP_AUDIENCES = ["todos", "fora_dos_contatos", "lista"] as const;
export type WhatsappAudience = (typeof WHATSAPP_AUDIENCES)[number];

/** Padrões das configurações do WhatsApp quando a caixa não define. */
export const WHATSAPP_DEFAULTS = {
  maxSendsPerHour: 200,
  staleReplyMinutes: 15,
  audience: "todos",
} as const satisfies {
  maxSendsPerHour: number;
  staleReplyMinutes: number;
  audience: WhatsappAudience;
};

/**
 * Campos do WhatsApp que só o serviço `whatsapp` escreve (status da conexão, número e nome). O
 * PATCH da caixa troca o `config` inteiro, mas `inboxes.update` sempre preserva estes campos.
 */
export const WHATSAPP_SERVICE_FIELDS = ["phone", "displayName", "status", "statusReason"] as const;

/**
 * Configuração por canal. Widget: cor, posição, mensagem inicial e `allowedDomains`. Página
 * pública: `slug` (único entre todos os workspaces), título e descrição. WhatsApp: número e nome
 * conectados, status da conexão e motivo (escritos só pelo serviço), limite de envios por hora,
 * minutos para mensagem atrasada, quem o bot atende e listas (números E.164).
 */
export type InboxConfig = {
  color?: string;
  position?: "left" | "right";
  initialMessage?: string;
  allowedDomains?: string[];
  slug?: string;
  title?: string;
  description?: string;
  phone?: string | null;
  displayName?: string | null;
  status?: WhatsappStatus;
  statusReason?: string | null;
  maxSendsPerHour?: number;
  staleReplyMinutes?: number;
  audience?: WhatsappAudience;
  allowList?: string[];
  blockList?: string[];
  [key: string]: unknown;
};

export const DEFAULT_GROUPING_WINDOW_MS = 4000;
export const DEFAULT_HANDOFF_MESSAGE =
  "Vou chamar alguém da equipe para continuar, só um instante.";

/** Chave pública da caixa (vai no trecho do widget): 24 bytes aleatórios em base64url. */
export function newPublicKey(): string {
  return randomBytes(24).toString("base64url");
}

export const inboxes = pgTable(
  "inboxes",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    channel: text("channel", { enum: INBOX_CHANNELS }).notNull(),
    mode: text("mode", { enum: INBOX_MODES }).notNull().default("bot"),
    /** Fonte da verdade de "qual atendente responde aqui"; nulo no modo `humano`. */
    attendantId: uuid("attendant_id").references(() => attendants.id, { onDelete: "set null" }),
    status: text("status", { enum: INBOX_STATUSES }).notNull().default("ativa"),
    schedule: jsonb("schedule").$type<InboxSchedule>().notNull().default({ days: {} }),
    outOfHoursMessage: text("out_of_hours_message"),
    handoffMessage: text("handoff_message").notNull().default(DEFAULT_HANDOFF_MESSAGE),
    groupingWindowMs: integer("grouping_window_ms").notNull().default(DEFAULT_GROUPING_WINDOW_MS),
    /** Volta automática ao bot depois de N horas sem resposta humana; nulo = desligada. */
    autoReturnHours: integer("auto_return_hours"),
    config: jsonb("config").$type<InboxConfig>().notNull().default({}),
    publicKey: text("public_key").notNull().$defaultFn(newPublicKey),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("inboxes_workspace_id_idx").on(t.workspaceId),
    index("inboxes_attendant_id_idx").on(t.attendantId),
    uniqueIndex("inboxes_public_key_unique").on(t.publicKey),
    uniqueIndex("inboxes_slug_unique")
      .on(sql`(${t.config}->>'slug')`)
      .where(sql`${t.channel} = 'pagina_publica'`),
    check("inboxes_grouping_window_ms_range", sql`${t.groupingWindowMs} between 1000 and 30000`),
    check(
      "inboxes_auto_return_hours_positive",
      sql`${t.autoReturnHours} is null or ${t.autoReturnHours} > 0`,
    ),
  ],
);

import { ApiError, errorMessage } from "./api";

/**
 * Caixas de entrada (Plano 4, Task 6 da API): tipos do contrato e as regras puras das telas
 * (rótulos, formulário ↔ corpo do PATCH, validação no cliente e erros da API por campo).
 */

export type InboxChannel = "widget" | "pagina_publica" | "whatsapp_qr";
export type InboxMode = "bot" | "bot_fora_do_horario" | "humano";
export type InboxStatus = "ativa" | "encerrada";

/** Faixa `HH:MM`–`HH:MM` (fim `24:00` vale); fim antes do início = cruza a meia-noite. */
export type ScheduleRange = { start: string; end: string };
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
/** Dia da semana (0 = domingo) → faixas. Dia sem faixa = fechado. */
export type InboxSchedule = { days: Partial<Record<Weekday, ScheduleRange[]>> };

export type WhatsappStatus =
  "aguardando_leitura" | "conectado" | "reconectando" | "desconectado" | "banido";
export type WhatsappAudience = "todos" | "fora_dos_contatos" | "lista";

export type InboxConfig = {
  color?: string;
  position?: "left" | "right";
  initialMessage?: string;
  allowedDomains?: string[];
  slug?: string;
  title?: string;
  description?: string;
  /** WhatsApp: só leitura (o serviço escreve; o PATCH ignora). */
  phone?: string | null;
  displayName?: string | null;
  status?: WhatsappStatus;
  statusReason?: string | null;
  /** WhatsApp: editáveis. */
  maxSendsPerHour?: number;
  staleReplyMinutes?: number;
  audience?: WhatsappAudience;
  allowList?: string[];
  blockList?: string[];
};

/** Padrões do WhatsApp quando a caixa não define (os mesmos do servidor). */
export const WHATSAPP_DEFAULTS = {
  maxSendsPerHour: 200,
  staleReplyMinutes: 15,
  audience: "todos",
} as const;

export const AUDIENCE_OPTIONS: readonly {
  value: WhatsappAudience;
  title: string;
  description: string;
}[] = [
  { value: "todos", title: "Todos", description: "O bot responde qualquer pessoa." },
  {
    value: "fora_dos_contatos",
    title: "Fora dos meus contatos",
    description: "Quem está na agenda do celular fica com a equipe.",
  },
  {
    value: "lista",
    title: "Só uma lista",
    description: "O bot responde só os números da lista.",
  },
];

/** GET /api/inboxes(/:id). */
export type Inbox = {
  id: string;
  name: string;
  channel: InboxChannel;
  mode: InboxMode;
  status: InboxStatus;
  attendantId: string | null;
  publicKey: string;
  schedule: InboxSchedule;
  outOfHoursMessage: string | null;
  handoffMessage: string;
  groupingWindowMs: number;
  autoReturnHours: number | null;
  config: InboxConfig;
  createdAt: string;
  updatedAt: string;
};

/** GET /api/inboxes/:id/snippet. */
export type InboxSnippet = { snippet: string; scriptUrl: string; publicKey: string };

export const CHANNEL_LABEL: Record<InboxChannel, string> = {
  widget: "Widget",
  pagina_publica: "Página pública",
  whatsapp_qr: "WhatsApp (QR code)",
};

export const MODE_OPTIONS: readonly { value: InboxMode; title: string; description: string }[] = [
  { value: "bot", title: "Atendente IA", description: "O atendente responde sempre." },
  {
    value: "bot_fora_do_horario",
    title: "Equipe no horário, IA fora",
    description: "No horário, sua equipe responde; fora dele, o atendente.",
  },
  { value: "humano", title: "Só a equipe", description: "O atendente não responde nesta caixa." },
];

export const MODE_LABEL = Object.fromEntries(MODE_OPTIONS.map((o) => [o.value, o.title])) as Record<
  InboxMode,
  string
>;

/** Semana começando na segunda, como no calendário brasileiro. */
export const WEEKDAYS: readonly { day: Weekday; label: string; short: string }[] = [
  { day: 1, label: "Segunda", short: "Seg" },
  { day: 2, label: "Terça", short: "Ter" },
  { day: 3, label: "Quarta", short: "Qua" },
  { day: 4, label: "Quinta", short: "Qui" },
  { day: 5, label: "Sexta", short: "Sex" },
  { day: 6, label: "Sábado", short: "Sáb" },
  { day: 0, label: "Domingo", short: "Dom" },
];

export const SLUG_PATTERN = /^[a-z0-9-]{3,40}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const COLOR = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/;
export const DEFAULT_COLOR = "#007aff";
export const MAX_DOMAINS = 20;
/** Mesmo limite da API (`MAX_PHONE_LIST` em `routes/inboxes.ts`). */
export const MAX_PHONE_LIST = 1000;

/** Modo com bot e sem atendente: a mensagem entra, mas ninguém responde (R-X). */
export function needsAttendantWarning(mode: InboxMode, attendantId: string | null | ""): boolean {
  return mode !== "humano" && !attendantId;
}

/** Faixa que termina antes de começar atravessa a meia-noite (ex.: 22:00–02:00). */
export function crossesMidnight(r: ScheduleRange): boolean {
  return r.end !== "24:00" && r.end < r.start;
}

/** Erro de uma faixa, em português; `null` se está boa. */
export function rangeError(r: ScheduleRange): string | null {
  if (!HHMM.test(r.start)) return "Início inválido.";
  if (!HHMM.test(r.end) && r.end !== "24:00") return "Fim inválido.";
  if (r.start === r.end) return "Início e fim iguais.";
  return null;
}

export function hasSchedule(schedule: InboxSchedule): boolean {
  return Object.values(schedule.days).some((ranges) => (ranges?.length ?? 0) > 0);
}

/** Endereço público da página (`<WEB_URL>/c/<slug>`). */
export function publicPageUrl(webUrl: string, slug: string): string {
  return `${webUrl.replace(/\/+$/, "")}/c/${slug}`;
}

/** Lista exata para o PUT de caixas do atendente, ligando ou desligando uma caixa. */
export function nextInboxIds(current: readonly string[], inboxId: string, on: boolean): string[] {
  const rest = current.filter((id) => id !== inboxId);
  return on ? [...rest, inboxId] : rest;
}

/** O que a página da caixa edita (números como texto, do jeito que o campo guarda). */
export type InboxForm = {
  name: string;
  mode: InboxMode;
  /** `""` = sem atendente. */
  attendantId: string;
  schedule: InboxSchedule;
  outOfHoursMessage: string;
  handoffMessage: string;
  /** Agrupamento em segundos (1 a 30); vai em ms. */
  groupingSeconds: string;
  /** Volta automática em horas (1 a 168); vazio = desligada. */
  autoReturnHours: string;
  color: string;
  position: "left" | "right";
  initialMessage: string;
  allowedDomains: string[];
  slug: string;
  title: string;
  description: string;
  /** WhatsApp: números como texto; listas em E.164. */
  maxSendsPerHour: string;
  staleReplyMinutes: string;
  audience: WhatsappAudience;
  allowList: string[];
  blockList: string[];
};

export function formFromInbox(inbox: Inbox): InboxForm {
  const c = inbox.config;
  return {
    name: inbox.name,
    mode: inbox.mode,
    attendantId: inbox.attendantId ?? "",
    schedule: structuredClone(inbox.schedule ?? { days: {} }),
    outOfHoursMessage: inbox.outOfHoursMessage ?? "",
    handoffMessage: inbox.handoffMessage,
    groupingSeconds: String(Math.round(inbox.groupingWindowMs / 1000)),
    autoReturnHours: inbox.autoReturnHours == null ? "" : String(inbox.autoReturnHours),
    color: c.color ?? "",
    position: c.position ?? "right",
    initialMessage: c.initialMessage ?? "",
    allowedDomains: [...(c.allowedDomains ?? [])],
    slug: c.slug ?? "",
    title: c.title ?? "",
    description: c.description ?? "",
    maxSendsPerHour: String(c.maxSendsPerHour ?? WHATSAPP_DEFAULTS.maxSendsPerHour),
    staleReplyMinutes: String(c.staleReplyMinutes ?? WHATSAPP_DEFAULTS.staleReplyMinutes),
    audience: c.audience ?? WHATSAPP_DEFAULTS.audience,
    allowList: [...(c.allowList ?? [])],
    blockList: [...(c.blockList ?? [])],
  };
}

/**
 * Config do canal, INTEIRA (no PATCH ela substitui a anterior). Textos vazios ficam de fora. No
 * WhatsApp, número, nome e status não vão: são do serviço e o servidor os preserva.
 */
export function configFromForm(form: InboxForm, channel: InboxChannel): InboxConfig {
  const text = (v: string) => (v.trim() === "" ? undefined : v.trim());
  const config: InboxConfig =
    channel === "whatsapp_qr"
      ? {
          maxSendsPerHour: Number(form.maxSendsPerHour),
          staleReplyMinutes: Number(form.staleReplyMinutes),
          audience: form.audience,
          allowList: [...form.allowList],
          blockList: [...form.blockList],
        }
      : channel === "pagina_publica"
        ? { slug: form.slug.trim(), title: text(form.title), description: text(form.description) }
        : {
            color: text(form.color),
            position: form.position,
            initialMessage: text(form.initialMessage),
            allowedDomains: form.allowedDomains.map((d) => d.trim()).filter((d) => d !== ""),
          };
  return Object.fromEntries(
    Object.entries(config).filter(([, v]) => v !== undefined),
  ) as InboxConfig;
}

/** Dias sem faixa somem do horário. */
function cleanSchedule(schedule: InboxSchedule): InboxSchedule {
  const days: InboxSchedule["days"] = {};
  for (const { day } of WEEKDAYS) {
    const ranges = schedule.days[day];
    if (ranges && ranges.length > 0) days[day] = ranges.map((r) => ({ ...r }));
  }
  return { days };
}

export type InboxPatch = {
  name: string;
  mode: InboxMode;
  attendantId?: string | null;
  schedule: InboxSchedule;
  outOfHoursMessage: string | null;
  handoffMessage: string;
  groupingWindowMs: number;
  autoReturnHours: number | null;
  config: InboxConfig;
};

/** Formulário (já validado) → corpo do PATCH. No modo humano o atendente não vai (o servidor zera). */
export function toPatch(form: InboxForm, channel: InboxChannel): InboxPatch {
  const auto = form.autoReturnHours.trim();
  return {
    name: form.name.trim(),
    mode: form.mode,
    ...(form.mode === "humano" ? {} : { attendantId: form.attendantId || null }),
    schedule: cleanSchedule(form.schedule),
    outOfHoursMessage: form.outOfHoursMessage.trim() === "" ? null : form.outOfHoursMessage.trim(),
    handoffMessage: form.handoffMessage.trim(),
    groupingWindowMs: Number(form.groupingSeconds) * 1000,
    autoReturnHours: auto === "" ? null : Number(auto),
    config: configFromForm(form, channel),
  };
}

export type FieldErrors = Record<string, string>;

const isInt = (v: string, min: number, max: number) =>
  /^\d+$/.test(v.trim()) && Number(v) >= min && Number(v) <= max;

const MESSAGES = {
  name: "Informe o nome.",
  slug: "Use de 3 a 40 letras minúsculas, números ou hífen.",
  groupingSeconds: "Use um número inteiro de 1 a 30.",
  autoReturnHours: "Use um número inteiro de 1 a 168, ou deixe vazio.",
  color: "Use uma cor no formato #rrggbb.",
  handoffMessage: "Escreva a mensagem de passagem para humano.",
  domain: "Use só o domínio, como loja.com.br.",
  maxSendsPerHour: "Use um número inteiro de 1 a 1.000.",
  staleReplyMinutes: "Use um número inteiro de 1 a 1.440.",
  phoneList: "Use números com DDI e DDD, como +55 11 98888-7777.",
} as const;

const E164 = /^\+[1-9]\d{9,14}$/;

/** Validação no cliente; chave = caminho do campo (o mesmo que a API usa nos `issues`). */
export function validateForm(form: InboxForm, channel: InboxChannel): FieldErrors {
  const errors: FieldErrors = {};
  if (form.name.trim() === "") errors.name = MESSAGES.name;
  if (form.handoffMessage.trim() === "") errors.handoffMessage = MESSAGES.handoffMessage;
  if (!isInt(form.groupingSeconds, 1, 30)) errors.groupingWindowMs = MESSAGES.groupingSeconds;
  if (form.autoReturnHours.trim() !== "" && !isInt(form.autoReturnHours, 1, 168)) {
    errors.autoReturnHours = MESSAGES.autoReturnHours;
  }
  for (const { day } of WEEKDAYS) {
    (form.schedule.days[day] ?? []).forEach((r, i) => {
      const err = rangeError(r);
      if (err) errors[`schedule.days.${day}.${i}`] = err;
    });
  }
  if (channel === "whatsapp_qr") {
    if (!isInt(form.maxSendsPerHour, 1, 1000)) {
      errors["config.maxSendsPerHour"] = MESSAGES.maxSendsPerHour;
    }
    if (!isInt(form.staleReplyMinutes, 1, 1440)) {
      errors["config.staleReplyMinutes"] = MESSAGES.staleReplyMinutes;
    }
    for (const key of ["allowList", "blockList"] as const) {
      const list = form[key];
      if (list.length > MAX_PHONE_LIST) {
        errors[`config.${key}`] = `No máximo ${MAX_PHONE_LIST} números.`;
      } else if (list.some((p) => !E164.test(p))) {
        errors[`config.${key}`] = MESSAGES.phoneList;
      }
    }
  } else if (channel === "pagina_publica") {
    if (!SLUG_PATTERN.test(form.slug.trim())) errors["config.slug"] = MESSAGES.slug;
  } else {
    if (form.color.trim() !== "" && !COLOR.test(form.color.trim())) {
      errors["config.color"] = MESSAGES.color;
    }
    if (form.allowedDomains.length > MAX_DOMAINS) {
      errors["config.allowedDomains"] = `No máximo ${MAX_DOMAINS} domínios.`;
    }
  }
  return errors;
}

/** Caminho de um `issue` da API → campo da tela. */
function fieldOfIssue(path: string): string {
  if (path.startsWith("config.allowedDomains")) return "config.allowedDomains";
  if (path.startsWith("config.allowList")) return "config.allowList";
  if (path.startsWith("config.blockList")) return "config.blockList";
  if (/^schedule\.days\.\d\.\d+/.test(path)) return path.split(".").slice(0, 4).join(".");
  if (path.startsWith("schedule")) return "schedule";
  return path;
}

const ISSUE_MESSAGES: Record<string, string> = {
  name: MESSAGES.name,
  handoffMessage: MESSAGES.handoffMessage,
  groupingWindowMs: MESSAGES.groupingSeconds,
  autoReturnHours: MESSAGES.autoReturnHours,
  "config.slug": MESSAGES.slug,
  "config.color": MESSAGES.color,
  "config.allowedDomains": MESSAGES.domain,
  "config.maxSendsPerHour": MESSAGES.maxSendsPerHour,
  "config.staleReplyMinutes": MESSAGES.staleReplyMinutes,
  "config.audience": "Escolha quem o bot atende.",
  "config.allowList": MESSAGES.phoneList,
  "config.blockList": MESSAGES.phoneList,
  "config.title": "No máximo 100 caracteres.",
  "config.description": "No máximo 500 caracteres.",
  "config.initialMessage": "No máximo 500 caracteres.",
  outOfHoursMessage: "No máximo 1.000 caracteres.",
  schedule: "Confira o horário.",
};

export type ApiFailure = { fields: FieldErrors; message: string };

/**
 * Erro da API ao criar ou salvar uma caixa → mensagens em pt-BR, no campo certo quando dá:
 * `slug_em_uso` e `invalid_body` (pelos `issues`) vão para o campo; o resto vira aviso geral.
 */
export function inboxFailure(err: unknown): ApiFailure {
  if (!(err instanceof ApiError)) return { fields: {}, message: errorMessage(err) };
  switch (err.code) {
    case "slug_em_uso":
      return {
        fields: { "config.slug": "Esse endereço já está em uso. Escolha outro." },
        message: "Esse endereço já está em uso. Escolha outro.",
      };
    case "caixa_em_modo_humano":
      return {
        fields: {},
        message: "Essa caixa está em modo humano: o atendente não responde nela.",
      };
    case "canal_indisponivel":
      return { fields: {}, message: "Esse canal ainda não está disponível." };
    case "canal_sem_trecho":
      return { fields: {}, message: "Só o widget tem trecho de código." };
    case "not_found":
      return { fields: {}, message: "Caixa ou atendente não encontrado. Recarregue a página." };
    case "invalid_body": {
      const body = err.body as { issues?: { path?: unknown; message?: unknown }[] } | undefined;
      const fields: FieldErrors = {};
      for (const issue of body?.issues ?? []) {
        if (typeof issue?.path !== "string") continue;
        const field = fieldOfIssue(issue.path);
        if (fields[field]) continue;
        fields[field] =
          ISSUE_MESSAGES[field] ??
          (field.startsWith("schedule.days.") ? "Faixa inválida." : "Valor inválido.");
      }
      return { fields, message: "Confira os campos destacados." };
    }
  }
  return { fields: {}, message: errorMessage(err) };
}

import type { AttendantConfig } from "@botbot/core/attendant-config";

export type AttendantStatus = "active" | "paused";

/** Linha da lista (GET /api/attendants). */
export type AttendantSummary = {
  id: string;
  name: string;
  avatarUrl: string | null;
  status: AttendantStatus;
  lastMessageAt: string | null;
};

/** Atendente com a config da versão atual (GET/PUT /api/attendants/:id). */
export type AttendantDetail = AttendantSummary & {
  createdAt: string;
  updatedAt: string;
  config: AttendantConfig;
  version: { id: string; number: number };
};

/** Versão gravada (GET /api/attendants/:id/versions), da mais nova para a mais antiga. */
export type AttendantVersion = {
  id: string;
  number: number;
  config: AttendantConfig;
  createdBy: string;
  createdAt: string;
};

/** Modelo de um provedor (GET /api/providers/:id/models). */
export type ModelInfo = {
  id: string;
  label: string;
  contextTokens: number | null;
  vision: boolean;
  tools: boolean;
  priceInPerMTok: number | null;
  priceOutPerMTok: number | null;
};

export const STATUS_LABEL: Record<AttendantStatus, string> = {
  active: "Ativo",
  paused: "Pausado",
};

/** Fuso usado quando o workspace não informa um (ou informa um inválido). */
export const DEFAULT_TIME_ZONE = "America/Sao_Paulo";

const formatters = new Map<string, Intl.DateTimeFormat>();

function dateTimeFormat(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("pt-BR", {
        timeZone,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      // Fuso desconhecido pelo Intl.
      return dateTimeFormat(DEFAULT_TIME_ZONE);
    }
    formatters.set(timeZone, f);
  }
  return f;
}

/** Data e hora no fuso do workspace (`/api/me`); `null` → "Nunca". */
export function formatDateTime(iso: string | null, timeZone: string = DEFAULT_TIME_ZONE): string {
  if (!iso) return "Nunca";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : dateTimeFormat(timeZone).format(d);
}

const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 0 });

/** Janela de contexto: 128000 → "128 mil tokens". */
export function formatContext(tokens: number | null): string | null {
  return tokens ? `${compact.format(tokens)} tokens` : null;
}

const usd = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

/** Preço por 1 milhão de tokens (entrada / saída); sem preço → `null`. */
export function formatPrice(m: Pick<ModelInfo, "priceInPerMTok" | "priceOutPerMTok">) {
  if (m.priceInPerMTok == null && m.priceOutPerMTok == null) return null;
  const f = (v: number | null) => (v == null ? "—" : usd.format(v));
  return `${f(m.priceInPerMTok)} / ${f(m.priceOutPerMTok)} por 1M tokens`;
}

/** Iniciais para o avatar sem foto ("Ana Paula" → "AP"). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : [parts[0]];
  return (
    letters
      .map((p) => p?.[0] ?? "")
      .join("")
      .toLocaleUpperCase("pt-BR") || "?"
  );
}

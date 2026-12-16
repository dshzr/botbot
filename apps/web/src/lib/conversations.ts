import { ApiError, errorMessage } from "./api";
import type { InboxChannel } from "./inboxes";

/**
 * Conversas (Plano 4, Tasks 4–6b da API): tipos do contrato e as regras puras da tela
 * (filtros, rótulos, mesclagem de mensagens que chegam pelo tempo real, erros em português).
 */

export type ConversationState = "bot" | "humano" | "encerrada";
export type Author = "contact" | "bot" | "human" | "system";
/** `aguardando_limite`: o limite de envios por hora da caixa (WhatsApp) está cheio; a mensagem espera. */
export type SendStatus = "pendente" | "aguardando_limite" | "enviada" | "erro" | "cancelada";

/** Item de GET /api/conversations. */
export type ConversationItem = {
  id: string;
  state: ConversationState;
  handoffReason: string | null;
  lastMessageFrom: "contact" | "bot" | "human" | null;
  inbox: { id: string; title: string; channel: InboxChannel };
  contact: { id: string; name: string | null; phone: string | null };
  lastMessage: { text: string | null; direction: "in" | "out"; createdAt: string } | null;
  lastMessageAt: string | null;
};

export type ConversationPage = { items: ConversationItem[]; nextCursor: string | null };

export type Message = {
  id: string;
  conversationId: string;
  direction: "in" | "out";
  author: Author;
  kind: "text" | "image" | "audio" | "document";
  text: string | null;
  mediaId: string | null;
  sendStatus: SendStatus | null;
  sendError: string | null;
  agentRunId: string | null;
  createdAt: string;
};

/** Conversa crua (respostas de assume/return-to-bot/close e `conversation.updated`). */
export type Conversation = {
  id: string;
  inboxId: string;
  contactId: string;
  attendantId: string | null;
  state: ConversationState;
  handoffReason: string | null;
  lastMessageFrom: string | null;
  lastActivityAt: string | null;
  closedAt: string | null;
  createdAt: string;
};

export type Contact = {
  id: string;
  name: string | null;
  phone: string | null;
  notes: string | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
};

/** GET /api/conversations/:id. */
export type ConversationDetail = {
  conversation: Conversation;
  contact: Contact | null;
  inbox: {
    id: string;
    title: string;
    channel: InboxChannel;
    mode: string;
    attendantId: string | null;
    status: string;
  } | null;
  messages: Message[];
  hasMore: boolean;
};

export type QuickReply = {
  id: string;
  shortcut: string;
  title: string;
  text: string;
  createdAt: string;
  updatedAt: string;
};

export type Step = {
  type: "tool_call";
  name: string;
  input: string | null;
  output: string | null;
  error: string | null;
  ms: number;
};

/** GET /api/runs/:id (só o que a tela usa). */
export type Run = { id: string; status: string; steps: Step[] | null };

export type Filter = "humano" | "bot" | "todas" | "encerradas";

export const FILTERS: readonly { value: Filter; label: string; empty: string }[] = [
  { value: "humano", label: "Para responder", empty: "Nenhuma conversa esperando a equipe" },
  { value: "bot", label: "Com o bot", empty: "Nenhuma conversa com o bot" },
  { value: "todas", label: "Todas", empty: "Nenhuma conversa ainda" },
  { value: "encerradas", label: "Encerradas", empty: "Nenhuma conversa encerrada" },
];

export function isFilter(value: unknown): value is Filter {
  return FILTERS.some((f) => f.value === value);
}

export const STATE_LABEL: Record<ConversationState, string> = {
  bot: "Com o bot",
  humano: "Com a equipe",
  encerrada: "Encerrada",
};

export const AUTHOR_LABEL: Record<Author, string> = {
  contact: "Contato",
  bot: "Atendente IA",
  human: "Equipe",
  system: "Sistema",
};

const HANDOFF_LABEL: Record<string, string> = {
  palavra_chave: "Usou uma palavra-chave de passagem",
  pedido_do_contato: "Pediu para falar com alguém",
  respostas_sem_saber: "O bot não soube responder",
  falha_de_ferramenta: "Uma ferramenta do bot falhou",
  atendente_sem_modelo: "O atendente está sem modelo",
  falha_do_modelo: "O modelo falhou",
};

/** Motivo da passagem para a equipe; motivos novos (do modelo) aparecem como texto legível. */
export function handoffLabel(reason: string | null): string | null {
  if (!reason) return null;
  return HANDOFF_LABEL[reason] ?? reason.replaceAll("_", " ");
}

export function contactName(contact: { name: string | null } | null | undefined): string {
  const name = contact?.name?.trim();
  return name ? name : "Visitante";
}

/** Pega só os campos do contrato (os eventos do tempo real trazem a linha inteira do banco). */
export function toMessage(raw: unknown): Message | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.conversationId !== "string") return null;
  const created = r.createdAt;
  return {
    id: r.id,
    conversationId: r.conversationId,
    direction: r.direction === "out" ? "out" : "in",
    author: (["contact", "bot", "human", "system"] as const).includes(r.author as Author)
      ? (r.author as Author)
      : "system",
    kind: (["text", "image", "audio", "document"] as const).includes(r.kind as Message["kind"])
      ? (r.kind as Message["kind"])
      : "text",
    text: typeof r.text === "string" ? r.text : null,
    mediaId: typeof r.mediaId === "string" ? r.mediaId : null,
    sendStatus: (typeof r.sendStatus === "string" ? r.sendStatus : null) as SendStatus | null,
    sendError: typeof r.sendError === "string" ? r.sendError : null,
    agentRunId: typeof r.agentRunId === "string" ? r.agentRunId : null,
    createdAt:
      typeof created === "string"
        ? created
        : created instanceof Date
          ? created.toISOString()
          : new Date().toISOString(),
  };
}

/** Insere ou troca a mensagem pelo id, mantendo a ordem cronológica. */
export function upsertMessage(list: readonly Message[], message: Message): Message[] {
  const i = list.findIndex((m) => m.id === message.id);
  if (i >= 0) {
    const next = list.slice();
    next[i] = message;
    return next;
  }
  const next = [...list, message];
  next.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return next;
}

/** Junta a página anterior (mais antiga) sem repetir mensagens. */
export function prependMessages(list: readonly Message[], older: readonly Message[]): Message[] {
  const ids = new Set(list.map((m) => m.id));
  return [...older.filter((m) => !ids.has(m.id)), ...list];
}

/** Entrada/saída de uma ferramenta: JSON bonito quando dá; senão o texto como veio. */
export function prettyStepText(value: string | null): string {
  if (value === null || value === "") return "—";
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

export const MAX_TEXT = 4000;
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
export const MEDIA_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "audio/wav",
] as const;

/** Confere o arquivo antes de subir; `null` = pode subir. */
export function fileProblem(file: { type: string; size: number }): string | null {
  if (!(MEDIA_TYPES as readonly string[]).includes(file.type))
    return "Esse tipo de arquivo não é aceito. Envie imagem, PDF ou áudio.";
  if (file.size > MAX_MEDIA_BYTES) return "O arquivo passa de 10 MB.";
  return null;
}

/** Erros das ações e envios da tela de conversas, em português. */
export function conversationError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "conversa_encerrada":
        return "Esta conversa já foi encerrada.";
      case "caixa_em_modo_humano":
        return "A caixa está no modo “Só a equipe”: não dá para devolver ao bot.";
      case "caixa_sem_atendente":
        return "A caixa está sem atendente: não dá para devolver ao bot.";
      case "mensagem_sem_erro":
        return "Essa mensagem já foi enviada.";
      case "tipo_nao_permitido":
      case "conteudo_nao_confere":
        return "Esse tipo de arquivo não é aceito. Envie imagem, PDF ou áudio.";
      case "arquivo_grande_demais":
        return "O arquivo passa de 10 MB.";
      case "atalho_em_uso":
        return "Esse atalho já está em uso.";
    }
    if (err.status === 400) return "Escreva uma mensagem de até 4.000 caracteres.";
    if (err.status === 404) return "Esta conversa não existe mais.";
  }
  return errorMessage(err);
}

/** Contagem do menu a partir da 1ª página de "Para responder" (até 30; "30+" se houver mais). */
export function countLabel(page: ConversationPage | null): string | null {
  if (!page || page.items.length === 0) return null;
  return page.nextCursor ? `${page.items.length}+` : String(page.items.length);
}

/** Hora curta para a lista: hoje → "14:05"; outro dia → "12/03". */
export function shortTime(iso: string | null, timeZone: string, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = new Intl.DateTimeFormat("pt-BR", { timeZone, dateStyle: "short" });
  if (day.format(d) === day.format(now))
    return new Intl.DateTimeFormat("pt-BR", { timeZone, timeStyle: "short" }).format(d);
  return new Intl.DateTimeFormat("pt-BR", { timeZone, day: "2-digit", month: "2-digit" }).format(d);
}

export function listPath(filter: Filter, q: string, cursor?: string | null): string {
  const params = new URLSearchParams({ filter });
  if (q.trim()) params.set("q", q.trim());
  if (cursor) params.set("cursor", cursor);
  return `/api/conversations?${params.toString()}`;
}

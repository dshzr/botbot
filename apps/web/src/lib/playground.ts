/**
 * Janela de teste do atendente: tipos da conversa (só na memória da página), montagem do
 * histórico enviado e a chamada em stream a `POST /api/attendants/:id/playground` (SSE).
 */
import { ApiError, type Fetcher, navigation } from "./api";
import { readSse } from "./sse";

/** Limite de mensagens da API (`MAX_PLAYGROUND_MESSAGES`). */
export const MAX_HISTORY_MESSAGES = 50;
/** Caracteres por mensagem aceitos pela API (`MAX_MESSAGE_CHARS`). */
export const MAX_MESSAGE_CHARS = 20_000;
/** Imagens por mensagem aceitas pela API. */
export const MAX_IMAGES_PER_MESSAGE = 4;
/** Tamanho máximo de uma imagem anexada (antes de virar base64). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/**
 * Soma dos `data:` URLs enviados num turno. O corpo da API vai até 16 MiB: as imagens mais
 * antigas saem do histórico antes de passar disso (o texto delas continua).
 */
export const IMAGE_HISTORY_BUDGET = 12 * 1024 * 1024;

export type AttachedImage = { id: string; url: string; mediaType: string; name: string };

export type TurnStep = {
  type: "tool_call";
  name: string;
  input: unknown;
  output: unknown;
  error: string | null;
  ms: number;
};

export type TurnReply = { text: string; handoff: { reason: string } | null; close: boolean };

export type TurnUsage = {
  inputTokens: number;
  outputTokens: number;
  model: string;
  usedFallback: boolean;
  /** "subscription" quando quem respondeu foi uma assinatura (R3). */
  billing?: "api" | "subscription";
};

/** Custo do turno no painel de passos: assinatura não tem custo por token. */
export function costLabel(usage: TurnUsage): string | null {
  return usage.billing === "subscription" ? "assinatura" : null;
}

export type ContactEntry = {
  kind: "contact";
  id: string;
  text: string;
  at: string;
  images: AttachedImage[];
};
export type ReplyEntry = TurnReply & { kind: "reply"; id: string; turnId: string; at: string };
export type ErrorEntry = {
  kind: "error";
  id: string;
  turnId: string;
  message: string;
  retryable: boolean;
};
export type ChatEntry = ContactEntry | ReplyEntry | ErrorEntry;

export type ApiMessage = {
  role: "contact" | "attendant";
  text: string;
  at: string;
  images?: { url: string; mediaType: string }[];
};

export type PlaygroundBody = {
  messages: ApiMessage[];
  override?: { providerId: string; model: string };
};

/** Trecho do FAQ usado no turno (evento `knowledge`). */
export type KnowledgeHit = {
  /** `null` em pergunta manual (aí vale `title`, a própria pergunta). */
  sourceTitle: string | null;
  title?: string | null;
  page: number | null;
  score: number;
  preview: string;
};
export type TurnKnowledge = { hits: KnowledgeHit[]; warning: string | null };

export type PlaygroundEvent =
  | { type: "knowledge"; knowledge: TurnKnowledge }
  | { type: "step"; step: TurnStep }
  | { type: "reply"; reply: TurnReply }
  | { type: "usage"; usage: TurnUsage }
  | { type: "error"; message: string };

/**
 * Conversa da página → mensagens da API: contato = o dono, atendente = respostas anteriores.
 * Erros e respostas vazias (encerrou sem despedida) ficam de fora; só as últimas
 * `MAX_HISTORY_MESSAGES`, com o texto no limite da API. As imagens da mensagem atual (a
 * última do contato) vão sempre; as do histórico entram uma a uma, da mais nova para a mais
 * antiga, até o orçamento: daí para trás, nenhuma vai.
 */
function plan(entries: readonly ChatEntry[]): { messages: ApiMessage[]; omitted: Set<string> } {
  const all: { msg: ApiMessage; images: AttachedImage[] }[] = [];
  for (const e of entries) {
    if (e.kind === "contact") {
      all.push({
        msg: { role: "contact", text: e.text.slice(0, MAX_MESSAGE_CHARS), at: e.at },
        images: e.images,
      });
    } else if (e.kind === "reply" && e.text) {
      all.push({
        msg: { role: "attendant", text: e.text.slice(0, MAX_MESSAGE_CHARS), at: e.at },
        images: [],
      });
    }
  }
  const omitted = new Set<string>();
  const start = Math.max(0, all.length - MAX_HISTORY_MESSAGES);
  for (const { images } of all.slice(0, start)) for (const img of images) omitted.add(img.id);
  const recent = all.slice(start);

  const currentIndex = recent.findLastIndex((m) => m.msg.role === "contact");
  let budget = IMAGE_HISTORY_BUDGET;
  let full = false;
  for (let i = recent.length - 1; i >= 0; i--) {
    const item = recent[i];
    if (!item?.images.length) continue;
    const kept: AttachedImage[] = [];
    if (i === currentIndex) {
      kept.push(...item.images);
      budget -= item.images.reduce((n, img) => n + img.url.length, 0);
    } else {
      for (let j = item.images.length - 1; j >= 0; j--) {
        const img = item.images[j];
        if (!img) continue;
        if (!full && img.url.length <= budget) {
          budget -= img.url.length;
          kept.unshift(img);
        } else {
          full = true;
          omitted.add(img.id);
        }
      }
    }
    if (kept.length) item.msg.images = kept.map(({ url, mediaType }) => ({ url, mediaType }));
  }
  return { messages: recent.map((m) => m.msg), omitted };
}

export function toApiMessages(entries: readonly ChatEntry[]): ApiMessage[] {
  return plan(entries).messages;
}

/** Imagens que o próximo turno não manda ao modelo (orçamento ou fora do limite de histórico). */
export function omittedImageIds(entries: readonly ChatEntry[]): Set<string> {
  return plan(entries).omitted;
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

async function errorBody(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  return text ? (parseJson(text) ?? text) : undefined;
}

function codeOf(body: unknown, status: number): string {
  const b = body as { error?: unknown } | undefined;
  return typeof b?.error === "string" && b.error ? b.error : `http_${status}`;
}

const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

/**
 * Roda um turno na janela de teste. `onEvent` recebe cada `step`, `reply`, `usage` e `error`
 * na ordem; resolve com `completed: true` quando chega o `done`. Erro HTTP antes do stream →
 * `ApiError` (ex.: 409 `attendant_not_ready`); falha de rede → `ApiError` `network_error`;
 * aborto pelo `signal` → o `AbortError` original.
 */
export async function streamPlayground(
  attendantId: string,
  body: PlaygroundBody,
  opts: { onEvent: (event: PlaygroundEvent) => void; signal?: AbortSignal; fetcher?: Fetcher },
): Promise<{ completed: boolean }> {
  const fetcher = opts.fetcher ?? fetch;
  let res: Response;
  try {
    res = await fetcher(`/api/attendants/${encodeURIComponent(attendantId)}/playground`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(body),
      credentials: "include",
      signal: opts.signal,
    });
  } catch (err) {
    if (isAbort(err) || opts.signal?.aborted) throw err;
    throw new ApiError(0, "network_error");
  }
  if (!res.ok || !res.body) {
    const data = await errorBody(res);
    if (res.status === 401) navigation.toLogin();
    throw new ApiError(res.status, codeOf(data, res.status), data);
  }

  try {
    for await (const { event, data } of readSse(res.body)) {
      const payload = parseJson(data);
      switch (event) {
        case "knowledge": {
          const k = payload as { hits?: unknown; warning?: unknown } | null;
          opts.onEvent({
            type: "knowledge",
            knowledge: {
              hits: Array.isArray(k?.hits) ? (k.hits as KnowledgeHit[]) : [],
              warning: typeof k?.warning === "string" ? k.warning : null,
            },
          });
          break;
        }
        case "step":
          opts.onEvent({ type: "step", step: payload as TurnStep });
          break;
        case "reply":
          opts.onEvent({ type: "reply", reply: payload as TurnReply });
          break;
        case "usage":
          opts.onEvent({ type: "usage", usage: payload as TurnUsage });
          break;
        case "error": {
          const message = (payload as { message?: unknown } | null)?.message;
          opts.onEvent({
            type: "error",
            message: typeof message === "string" && message ? message : "O turno falhou.",
          });
          break;
        }
        case "done":
          return { completed: true };
      }
    }
  } catch (err) {
    if (isAbort(err) || opts.signal?.aborted) throw err;
    return { completed: false };
  }
  return { completed: false };
}

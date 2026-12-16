import { ApiError, apiFetch, errorMessage } from "./api";
import { isSubscriptionKind, type Provider } from "./providers";
import type { RealtimeEvent } from "./realtime";

/**
 * Copiloto do dono (Plano 8): contrato das rotas `/api/copilot/*` e o estado da conversa aberta,
 * que junta o que veio do GET com os eventos do tempo real (`copilot.delta/step/pending/done`).
 */

export type CopilotStatus = { enabled: boolean; enabledAt: string | null };

export type ThreadSummary = { id: string; title: string; updatedAt: string };

export type ThreadInfo = ThreadSummary & {
  providerId: string | null;
  model: string | null;
  running?: boolean;
};

export type StepStatus = "rodando" | "ok" | "erro";

export type CopilotStep = {
  id: string;
  tool: string;
  title: string;
  status: StepStatus;
  link: string | null;
  summary: string | null;
};

export type PendingStatus = "aberta" | "resolvida" | "cancelada";

export type CopilotPending =
  | { id: string; kind: "confirmacao"; status: PendingStatus; tool: string; titulo: string }
  | { id: string; kind: "pergunta"; status: PendingStatus; pergunta: string; opcoes: string[] }
  | {
      id: string;
      kind: "segredo";
      status: PendingStatus;
      connectorId: string;
      nome: string;
      rotulo: string;
      conector: string;
    };

export type AttachmentInfo = { name: string; mediaType: string; size: number; chars: number };

export type CopilotMessage = {
  id: string;
  role: "dono" | "copiloto";
  text: string;
  createdAt: string;
  attachments: AttachmentInfo[];
  steps: CopilotStep[];
  pending: CopilotPending | null;
};

export type ThreadDetail = { thread: ThreadInfo; messages: CopilotMessage[] };

/** O que chegou pelo tempo real no turno em curso (some quando o GET traz a versão salva). */
export type LiveTurn = { text: string; steps: CopilotStep[]; pending: CopilotPending | null };

export const EMPTY_LIVE: LiveTurn = { text: "", steps: [], pending: null };

// ---------------------------------------------------------------- leitura defensiva

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Link interno do painel (o Copiloto só manda caminhos como `/atendentes/<id>`). */
export function safeLink(v: unknown): string | null {
  const link = strOrNull(v);
  return link && /^\/(?!\/)[^\s\\]*$/.test(link) ? link : null;
}

export function toStep(raw: unknown, index = 0): CopilotStep | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const status = s.status === "ok" || s.status === "erro" ? s.status : "rodando";
  const tool = str(s.tool);
  if (!tool) return null;
  return {
    id: str(s.id) || `${tool}-${index}`,
    tool,
    title: str(s.title, tool),
    status,
    link: safeLink(s.link),
    summary: strOrNull(s.summary),
  };
}

export function toPending(raw: unknown): CopilotPending | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const id = str(p.id);
  if (!id) return null;
  const status: PendingStatus =
    p.status === "resolvida" || p.status === "cancelada" ? p.status : "aberta";
  if (p.kind === "confirmacao") {
    return {
      id,
      kind: "confirmacao",
      status,
      tool: str(p.tool),
      titulo: str(p.titulo, str(p.tool)),
    };
  }
  if (p.kind === "pergunta") {
    const opcoes = Array.isArray(p.opcoes) ? p.opcoes.filter((o) => typeof o === "string") : [];
    return { id, kind: "pergunta", status, pergunta: str(p.pergunta), opcoes };
  }
  if (p.kind === "segredo") {
    return {
      id,
      kind: "segredo",
      status,
      connectorId: str(p.connectorId),
      nome: str(p.nome),
      rotulo: str(p.rotulo, str(p.nome)),
      conector: str(p.conector),
    };
  }
  return null;
}

function toMessage(raw: unknown): CopilotMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (m.role !== "dono" && m.role !== "copiloto") return null;
  const steps = Array.isArray(m.steps)
    ? m.steps.map(toStep).filter((s): s is CopilotStep => s !== null)
    : [];
  const attachments = Array.isArray(m.attachments)
    ? m.attachments.flatMap((a) => {
        if (!a || typeof a !== "object") return [];
        const x = a as Record<string, unknown>;
        return [
          {
            name: str(x.name, "anexo"),
            mediaType: str(x.mediaType),
            size: typeof x.size === "number" ? x.size : 0,
            chars: typeof x.chars === "number" ? x.chars : 0,
          },
        ];
      })
    : [];
  return {
    id: str(m.id),
    role: m.role,
    text: str(m.text),
    createdAt: str(m.createdAt),
    attachments,
    steps,
    pending: toPending(m.pending),
  };
}

export function toThreadDetail(raw: unknown): ThreadDetail {
  const r = (raw ?? {}) as { thread?: Record<string, unknown>; messages?: unknown };
  const t = r.thread ?? {};
  return {
    thread: {
      id: str(t.id),
      title: str(t.title, "Nova conversa"),
      updatedAt: str(t.updatedAt),
      providerId: strOrNull(t.providerId),
      model: strOrNull(t.model),
      running: t.running === true,
    },
    messages: Array.isArray(r.messages)
      ? r.messages.map(toMessage).filter((m): m is CopilotMessage => m !== null)
      : [],
  };
}

// ---------------------------------------------------------------- tempo real

export type CopilotEvent = Extract<RealtimeEvent, { type: `copilot.${string}` }>;

export function isCopilotEvent(event: RealtimeEvent): event is CopilotEvent {
  return event.type.startsWith("copilot.");
}

/**
 * Aplica um evento do Copiloto ao turno ao vivo da conversa `threadId`. Eventos de outra conversa
 * não mudam nada (devolve o mesmo objeto). `copilot.done` é tratado por quem chama (recarrega).
 */
export function applyLiveEvent(live: LiveTurn, threadId: string, event: CopilotEvent): LiveTurn {
  if (event.payload.threadId !== threadId) return live;
  switch (event.type) {
    case "copilot.delta": {
      const text = str(event.payload.text).trim();
      if (!text) return live;
      return { ...live, text: live.text ? `${live.text}\n\n${text}` : text };
    }
    case "copilot.step": {
      const step = toStep(event.payload.step, live.steps.length);
      if (!step) return live;
      const known = live.steps.some((s) => s.id === step.id);
      const steps = known
        ? live.steps.map((s) => (s.id === step.id ? step : s))
        : [...live.steps, step];
      return { ...live, steps };
    }
    case "copilot.pending": {
      const pending = toPending(event.payload.pending);
      return pending ? { ...live, pending } : live;
    }
    default:
      return live;
  }
}

/** A pendência aberta mais recente da conversa (só uma fica aberta por vez). */
export function openPending(messages: CopilotMessage[], live: LiveTurn): CopilotPending | null {
  if (live.pending?.status === "aberta") return live.pending;
  for (let i = messages.length - 1; i >= 0; i--) {
    const p = messages[i]?.pending;
    if (p) return p.status === "aberta" ? p : null;
  }
  return null;
}

// ---------------------------------------------------------------- provedor e modelo

/**
 * Provedores que o Copiloto pode usar (P8-8): assinaturas conectadas primeiro, depois os de
 * chave; assinatura sem login fica de fora (o turno falharia).
 */
export function usableProviders(providers: Provider[]): Provider[] {
  const subs = providers.filter((p) => isSubscriptionKind(p.kind) && p.status === "ok");
  const keys = providers.filter((p) => !isSubscriptionKind(p.kind));
  return [...subs, ...keys];
}

/** Provedor inicial: o da conversa (se ainda existe), senão a primeira assinatura conectada. */
export function defaultProviderId(usable: Provider[], threadProviderId: string | null): string {
  if (threadProviderId && usable.some((p) => p.id === threadProviderId)) return threadProviderId;
  return usable[0]?.id ?? "";
}

// ---------------------------------------------------------------- anexos

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT = 20_000;
export const ACCEPTED_EXTENSIONS = [".pdf", ".txt", ".md", ".docx"] as const;
export const ACCEPT_ATTR = [
  ...ACCEPTED_EXTENSIONS,
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
].join(",");

type FileLike = { name: string; size: number };

/** Separa os arquivos aceitos dos recusados, com o motivo em português. */
export function pickFiles<F extends FileLike>(
  current: F[],
  incoming: F[],
): { accepted: F[]; errors: string[] } {
  const accepted: F[] = [];
  const errors: string[] = [];
  for (const f of incoming) {
    const ext = f.name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "";
    if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
      errors.push(`“${f.name}” não é PDF, TXT, MD ou DOCX.`);
      continue;
    }
    if (f.size > MAX_FILE_BYTES) {
      errors.push(`“${f.name}” passa de 10 MB.`);
      continue;
    }
    if (current.length + accepted.length >= MAX_FILES) {
      errors.push(`Até ${MAX_FILES} arquivos por mensagem.`);
      break;
    }
    accepted.push(f);
  }
  return { accepted, errors };
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

// ---------------------------------------------------------------- chamadas

export const copilotApi = {
  status: () => apiFetch<CopilotStatus>("/api/copilot/status"),
  enable: () => apiFetch<{ enabled: true }>("/api/copilot/enable", { method: "POST", body: {} }),
  disable: () => apiFetch<{ enabled: false }>("/api/copilot/disable", { method: "POST", body: {} }),
  threads: () => apiFetch<{ threads: ThreadSummary[] }>("/api/copilot/threads"),
  createThread: () =>
    apiFetch<{ thread: ThreadInfo }>("/api/copilot/threads", { method: "POST", body: {} }),
  thread: async (id: string) =>
    toThreadDetail(await apiFetch<unknown>(`/api/copilot/threads/${encodeURIComponent(id)}`)),
  removeThread: (id: string) =>
    apiFetch<void>(`/api/copilot/threads/${encodeURIComponent(id)}`, { method: "DELETE" }),
  stop: (id: string) =>
    apiFetch<unknown>(`/api/copilot/threads/${encodeURIComponent(id)}/stop`, {
      method: "POST",
      body: {},
    }),
  answer: (
    id: string,
    body: {
      pendingId: string;
      kind: "confirmar" | "cancelar" | "resposta" | "segredo_ok";
      text?: string;
    },
  ) =>
    apiFetch<unknown>(`/api/copilot/threads/${encodeURIComponent(id)}/answer`, {
      method: "POST",
      body,
    }),
};

export type TurnInput = { text: string; providerId: string; model: string; files: File[] };

/** Corpo do turno: JSON sem anexo; com anexo, multipart (`text`, `providerId`, `model`, `files`). */
export function turnBody(input: TurnInput): FormData | Record<string, string> {
  if (input.files.length === 0) {
    return { text: input.text, providerId: input.providerId, model: input.model };
  }
  const form = new FormData();
  form.set("text", input.text);
  form.set("providerId", input.providerId);
  form.set("model", input.model);
  for (const f of input.files) form.append("files", f, f.name);
  return form;
}

export function sendTurn(threadId: string, input: TurnInput) {
  return apiFetch<{ turnId: string }>(`/api/copilot/threads/${encodeURIComponent(threadId)}/turn`, {
    method: "POST",
    body: turnBody(input),
  });
}

/**
 * Segredo do cartão seguro (P8-5): vai direto ao conector, nunca ao Copiloto. Conector MCP guarda
 * o cabeçalho de autorização em `authHeader`; HTTP guarda em `secrets[nome]`.
 */
export function secretPatch(
  kind: string,
  nome: string,
  value: string,
): { authHeader: string } | { secrets: Record<string, string> } {
  if (kind === "mcp" && nome === "authorization") return { authHeader: value };
  return { secrets: { [nome]: value } };
}

export async function saveSecret(connectorId: string, nome: string, value: string) {
  const path = `/api/connectors/${encodeURIComponent(connectorId)}`;
  const { connector } = await apiFetch<{ connector: { kind: string } }>(path);
  await apiFetch<unknown>(path, {
    method: "PATCH",
    body: secretPatch(connector.kind, nome, value),
  });
}

// ---------------------------------------------------------------- mensagens de erro

export function copilotErrorMessage(err: unknown, fallback?: string): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "copiloto_ocupado":
        return "O Copiloto ainda está trabalhando nesta conversa. Espere terminar ou toque em Parar.";
      case "copiloto_desativado":
        return "O Copiloto está desativado. Ative de novo para continuar.";
      case "provedor_invalido":
        return "Esse provedor não está disponível. Escolha outro provedor ou modelo.";
      case "anexos_demais":
        return `Até ${MAX_FILES} arquivos por mensagem.`;
      case "arquivo_grande_demais":
        return "Um dos arquivos passa de 10 MB.";
      case "pendencia_fechada":
        return "Esse pedido já foi respondido ou cancelado.";
      case "segredo_ausente":
        return "O segredo ainda não foi salvo no conector. Tente de novo.";
      case "resposta_invalida":
        return "Escreva a resposta antes de enviar.";
    }
    if (err.status === 415) return "Não deu para ler o arquivo. Mande PDF, TXT, MD ou DOCX.";
    if (err.status === 413) return "O arquivo é grande demais.";
  }
  return errorMessage(err, fallback);
}

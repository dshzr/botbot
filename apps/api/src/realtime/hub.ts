import { type Db, scoped } from "@botbot/db";
import type { BotbotEvent } from "@botbot/queue";
import type { FastifyBaseLogger } from "fastify";
import type { WebSocket } from "ws";

/** Visitante já autenticado: caixa e `contacts.external_id` (sha256 do token, nunca o token). */
export type VisitorIdentity = { workspaceId: string; inboxId: string; externalId: string };

/** O que o visitante recebe (ruling R-O): sem campos internos e sem nome de atendente. */
export type VisitorMessage = {
  id: string;
  conversationId: string;
  direction: "in" | "out";
  author: "contact" | "atendente";
  kind: string;
  text: string;
  mediaId: string | null;
  createdAt: string;
};

export type HubOptions = {
  db: Db;
  log: FastifyBaseLogger;
  /** Abre a inscrição única no Valkey (chamada no primeiro socket; `close` no encerramento). */
  subscribe: (handler: (event: BotbotEvent) => void) => Promise<{ close(): Promise<void> }>;
  /** Intervalo do ping (padrão 25 s); quem não respondeu ao anterior é derrubado. */
  pingMs?: number;
  /** Sockets abertos por visitante (padrão 5). */
  maxPerVisitor?: number;
  /** Sockets públicos abertos por IP (padrão 20), contando os que ainda não se autenticaram. */
  maxPerIp?: number;
};

export type HubStats = {
  panel: number;
  visitor: number;
  /** Sockets públicos abertos (autenticados ou não), somando todos os IPs. */
  pending: number;
  subscribed: boolean;
  /** Timers vivos do hub (ping); 0 quando não há socket. */
  timers: number;
};

export type Hub = {
  /**
   * Socket do painel: recebe todos os eventos do workspace. Resolve depois da inscrição ativa.
   * `role` decide quem recebe os quadros só do dono (Copiloto).
   */
  addPanel(socket: WebSocket, workspaceId: string, role?: string): Promise<boolean>;
  /** Quadro só para os sockets do painel do dono deste workspace (Copiloto; fora do Valkey). */
  toOwners(workspaceId: string, frame: { type: string; payload: unknown }): void;
  /** Visitante autenticado; `false` quando passou do limite por visitante. */
  addVisitor(socket: WebSocket, who: VisitorIdentity): Promise<"ok" | "limit" | "closed">;
  /** Já há sockets públicos demais deste IP? (checado antes do upgrade) */
  ipFull(ip: string): boolean;
  /** Conta o socket público do IP até ele fechar; `false` se passou do limite. */
  holdIp(socket: WebSocket, ip: string): boolean;
  stats(): HubStats;
  /** Fecha os sockets do hub (1001), o timer e a inscrição. */
  close(): Promise<void>;
};

const OWNER_CACHE_MAX = 5000;

type Client =
  | { kind: "panel"; socket: WebSocket; alive: boolean; workspaceId: string; role: string | null }
  | ({ kind: "visitor"; socket: WebSocket; alive: boolean } & VisitorIdentity);

/** Mensagem do evento no formato do banco (publicada pelo worker), validada só no que importa. */
type EventMessage = {
  id: string;
  conversationId: string;
  inboxId: string;
  direction: "in" | "out";
  author: string;
  kind: string;
  text: string;
  mediaId: string | null;
  sendStatus: string | null;
  createdAt: string;
};

function eventMessage(event: BotbotEvent): EventMessage | null {
  if (event.type !== "message.created" && event.type !== "message.updated") return null;
  const m = event.payload.message as Partial<EventMessage> | null | undefined;
  if (!m || typeof m !== "object") return null;
  if (
    typeof m.id !== "string" ||
    typeof m.conversationId !== "string" ||
    typeof m.inboxId !== "string" ||
    (m.direction !== "in" && m.direction !== "out") ||
    typeof m.author !== "string" ||
    typeof m.kind !== "string" ||
    typeof m.text !== "string" ||
    typeof m.createdAt !== "string"
  ) {
    return null;
  }
  return m as EventMessage;
}

/**
 * Ruling R-O: o visitante vê a própria mensagem quando ela é criada (entrada) e a do atendente
 * quando ela fica `enviada`. Pendente, erro e cancelada nunca chegam. Bot, humano e sistema
 * aparecem todos como "atendente".
 */
export function visibleToVisitor(event: BotbotEvent): EventMessage | null {
  const m = eventMessage(event);
  if (!m) return null;
  if (m.direction === "in") return event.type === "message.created" ? m : null;
  return m.sendStatus === "enviada" ? m : null;
}

export function toVisitorMessage(m: EventMessage): VisitorMessage {
  return {
    id: m.id,
    conversationId: m.conversationId,
    direction: m.direction,
    author: m.author === "contact" ? "contact" : "atendente",
    kind: m.kind,
    text: m.text,
    mediaId: typeof m.mediaId === "string" ? m.mediaId : null,
    createdAt: m.createdAt,
  };
}

function sendJson(socket: WebSocket, data: unknown) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(data));
}

/**
 * Hub de tempo real, um por processo: UMA inscrição no Valkey para todos os sockets (aberta no
 * primeiro socket), distribuição em memória por workspace e, para o visitante, pelo contato
 * dono da conversa. Um timer de ping só, ligado enquanto houver socket.
 */
export function createHub(opts: HubOptions): Hub {
  const pingMs = opts.pingMs ?? 25_000;
  const maxPerVisitor = opts.maxPerVisitor ?? 5;
  const maxPerIp = opts.maxPerIp ?? 20;
  const clients = new Set<Client>();
  const perIp = new Map<string, number>();
  /** `workspaceId:conversationId` → `external_id` do contato (o dono da conversa não muda). */
  const owners = new Map<string, string | null>();
  let subscription: Promise<{ close(): Promise<void> }> | null = null;
  let subscribed = false;
  let pingTimer: NodeJS.Timeout | null = null;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  const ensureSubscribed = () => {
    if (!subscription) {
      subscription = opts
        .subscribe((event) => {
          // Em ordem: a busca do dono da conversa não pode inverter as mensagens.
          queue = queue
            .then(() => dispatch(event))
            .catch((err: unknown) =>
              opts.log.warn(
                { errorType: err instanceof Error ? err.name : typeof err, type: event.type },
                "evento de tempo real não distribuído",
              ),
            );
        })
        .then((s) => {
          subscribed = true;
          return s;
        })
        .catch((err: unknown) => {
          subscription = null;
          throw err;
        });
    }
    return subscription;
  };

  const ownerOf = async (workspaceId: string, conversationId: string) => {
    const key = `${workspaceId}:${conversationId}`;
    if (owners.has(key)) return owners.get(key) ?? null;
    const s = scoped(opts.db, workspaceId);
    const conversation = await s.conversations.get(conversationId);
    const contact = conversation ? await s.contacts.get(conversation.contactId) : null;
    const externalId = contact?.externalId ?? null;
    // Conversa ainda inexistente não entra no cache (pode ser criada logo depois).
    if (conversation) {
      if (owners.size >= OWNER_CACHE_MAX) {
        const oldest = owners.keys().next().value;
        if (oldest !== undefined) owners.delete(oldest);
      }
      owners.set(key, externalId);
    }
    return externalId;
  };

  async function dispatch(event: BotbotEvent) {
    const visitors: Extract<Client, { kind: "visitor" }>[] = [];
    for (const c of clients) {
      if (c.workspaceId !== event.workspaceId) continue;
      if (c.kind === "panel") sendJson(c.socket, event);
      else visitors.push(c);
    }
    if (visitors.length === 0) return;
    const m = visibleToVisitor(event);
    if (!m) return;
    const inInbox = visitors.filter((v) => v.inboxId === m.inboxId);
    if (inInbox.length === 0) return;
    const owner = await ownerOf(event.workspaceId, m.conversationId);
    if (!owner) return;
    const frame = { type: "message", payload: toVisitorMessage(m) };
    for (const v of inInbox) {
      if (v.externalId === owner && clients.has(v)) sendJson(v.socket, frame);
    }
  }

  const stopPingIfIdle = () => {
    if (clients.size === 0 && pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const startPing = () => {
    if (pingTimer) return;
    pingTimer = setInterval(() => {
      for (const c of clients) {
        if (!c.alive) {
          c.socket.terminate();
          continue;
        }
        c.alive = false;
        try {
          c.socket.ping();
        } catch {
          c.socket.terminate();
        }
      }
    }, pingMs);
    pingTimer.unref();
  };

  const track = (c: Client) => {
    clients.add(c);
    c.socket.on("pong", () => {
      c.alive = true;
    });
    c.socket.once("close", () => {
      clients.delete(c);
      stopPingIfIdle();
    });
    startPing();
  };

  const isOpen = (socket: WebSocket) => !closed && socket.readyState === socket.OPEN;

  return {
    async addPanel(socket, workspaceId, role) {
      await ensureSubscribed();
      if (!isOpen(socket)) return false;
      track({ kind: "panel", socket, alive: true, workspaceId, role: role ?? null });
      sendJson(socket, { type: "ready" });
      return true;
    },

    async addVisitor(socket, who) {
      await ensureSubscribed();
      if (!isOpen(socket)) return "closed";
      let same = 0;
      for (const c of clients) {
        if (c.kind === "visitor" && c.inboxId === who.inboxId && c.externalId === who.externalId) {
          same++;
        }
      }
      if (same >= maxPerVisitor) return "limit";
      track({ kind: "visitor", socket, alive: true, ...who });
      sendJson(socket, { type: "ready" });
      return "ok";
    },

    toOwners(workspaceId, frame) {
      for (const c of clients) {
        if (c.kind === "panel" && c.workspaceId === workspaceId && c.role === "owner") {
          sendJson(c.socket, { type: frame.type, workspaceId, payload: frame.payload });
        }
      }
    },

    ipFull: (ip) => (perIp.get(ip) ?? 0) >= maxPerIp,

    holdIp(socket, ip) {
      const count = perIp.get(ip) ?? 0;
      if (count >= maxPerIp) return false;
      perIp.set(ip, count + 1);
      socket.once("close", () => {
        const left = (perIp.get(ip) ?? 1) - 1;
        if (left <= 0) perIp.delete(ip);
        else perIp.set(ip, left);
      });
      return true;
    },

    stats() {
      let panel = 0;
      let visitor = 0;
      for (const c of clients) {
        if (c.kind === "panel") panel++;
        else visitor++;
      }
      let pending = 0;
      for (const n of perIp.values()) pending += n;
      return { panel, visitor, pending, subscribed, timers: pingTimer ? 1 : 0 };
    },

    async close() {
      closed = true;
      // 1001 = "indo embora": o cliente reconecta e busca o que perdeu pela API.
      for (const c of clients) c.socket.close(1001, "servidor encerrando");
      clients.clear();
      perIp.clear();
      stopPingIfIdle();
      const s = subscription;
      subscription = null;
      subscribed = false;
      owners.clear();
      if (s) await (await s.catch(() => null))?.close();
      await queue;
    },
  };
}

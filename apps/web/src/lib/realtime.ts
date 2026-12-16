/**
 * Tempo real do painel (Plano 4, Task 4 da API): um único WebSocket em `/api/ws`, com reconexão.
 * O primeiro quadro de cada conexão é `{type:"ready"}`; depois vêm os eventos
 * `{type, workspaceId, payload}`. A cada `ready` depois de uma queda, quem ouve recarrega o que
 * mostra (a API não reenvia o que se perdeu).
 */

export type RealtimeEvent =
  | {
      type: "message.created" | "message.updated";
      payload: { conversationId: string; message: unknown };
    }
  | {
      type: "conversation.updated";
      payload: { conversation: Record<string, unknown>; created?: boolean };
    }
  | { type: "conversation.state"; payload: { conversationId: string; state: string } }
  | { type: "conversation.handoff"; payload: { conversationId: string; reason: string | null } }
  | { type: "inbox.updated"; payload: { inbox: Record<string, unknown> } }
  /** Plano 5: QR novo para ler e código de pareamento, por caixa WhatsApp. */
  | { type: "whatsapp.qr"; payload: { inboxId: string; qr: string } }
  | { type: "whatsapp.pairing_code"; payload: { inboxId: string; code: string } }
  /** Plano 8: Copiloto do dono (só chega aos sockets do dono). */
  | { type: "copilot.delta"; payload: { threadId: string; text: string } }
  | { type: "copilot.step"; payload: { threadId: string; step: Record<string, unknown> } }
  | { type: "copilot.pending"; payload: { threadId: string; pending: Record<string, unknown> } }
  | { type: "copilot.done"; payload: { threadId: string } };

export type RealtimeStatus = "connecting" | "open" | "closed";

type SocketLike = {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(code?: number): void;
};

export type RealtimeOptions = {
  url: string;
  createSocket?: (url: string) => SocketLike;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  /** Espera entre tentativas: 1 s, 2 s, 4 s… até `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
};

const EVENT_TYPES = new Set([
  "message.created",
  "message.updated",
  "conversation.updated",
  "conversation.state",
  "conversation.handoff",
  "inbox.updated",
  "whatsapp.qr",
  "whatsapp.pairing_code",
  "copilot.delta",
  "copilot.step",
  "copilot.pending",
  "copilot.done",
]);

/** Lê um quadro do WebSocket: `"ready"`, um evento conhecido ou `null` (ignorar). */
export function parseFrame(data: unknown): "ready" | RealtimeEvent | null {
  if (typeof data !== "string") return null;
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return null;
  }
  if (!frame || typeof frame !== "object") return null;
  const f = frame as { type?: unknown; payload?: unknown };
  if (f.type === "ready") return "ready";
  if (typeof f.type !== "string" || !EVENT_TYPES.has(f.type)) return null;
  if (!f.payload || typeof f.payload !== "object") return null;
  return { type: f.type, payload: f.payload } as RealtimeEvent;
}

/**
 * `ws(s)://` de `/api/ws`: na base informada (a API em dev, `PUBLIC_API_URL` em produção) ou,
 * sem base, na origem da página.
 */
export function wsUrl(base: string, location: { protocol: string; host: string }): string {
  const root = base ? base.replace(/\/+$/, "") : `${location.protocol}//${location.host}`;
  return `${root.replace(/^http/, "ws")}/api/ws`;
}

export class RealtimeClient {
  private readonly opts: Required<Omit<RealtimeOptions, "url">> & { url: string };
  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private attempts = 0;
  private stopped = true;
  private everReady = false;
  private readonly eventListeners = new Set<(event: RealtimeEvent) => void>();
  private readonly readyListeners = new Set<(reconnected: boolean) => void>();
  private readonly statusListeners = new Set<(status: RealtimeStatus) => void>();

  constructor(options: RealtimeOptions) {
    this.opts = {
      createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      ...options,
    };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.opts.clearTimer(this.timer);
    this.timer = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onclose = null;
      s.onmessage = null;
      s.onerror = null;
      s.close(1000);
    }
  }

  onEvent(fn: (event: RealtimeEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  /** `reconnected` é `true` em toda conexão depois da primeira: hora de recarregar. */
  onReady(fn: (reconnected: boolean) => void): () => void {
    this.readyListeners.add(fn);
    return () => this.readyListeners.delete(fn);
  }

  onStatus(fn: (status: RealtimeStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private emitStatus(status: RealtimeStatus) {
    for (const fn of this.statusListeners) fn(status);
  }

  private connect() {
    this.timer = null;
    this.emitStatus("connecting");
    let socket: SocketLike;
    try {
      socket = this.opts.createSocket(this.opts.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onmessage = (ev) => {
      const frame = parseFrame(ev.data);
      if (frame === null) return;
      if (frame === "ready") {
        this.attempts = 0;
        const reconnected = this.everReady;
        this.everReady = true;
        this.emitStatus("open");
        for (const fn of this.readyListeners) fn(reconnected);
        return;
      }
      for (const fn of this.eventListeners) fn(frame);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.emitStatus("closed");
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      // O `close` vem logo depois e cuida da reconexão.
    };
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    const delay = Math.min(this.opts.maxDelayMs, this.opts.baseDelayMs * 2 ** this.attempts);
    this.attempts += 1;
    this.timer = this.opts.setTimer(() => this.connect(), delay);
  }
}

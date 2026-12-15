import { el, safeColor } from "./dom.ts";

/** Mensagem como o servidor manda ao visitante (rota `GET messages` e WebSocket público). */
export type VisitorMessage = {
  id: string;
  conversationId: string;
  direction: "in" | "out";
  author: "contact" | "atendente";
  kind: string;
  text: string | null;
  mediaId: string | null;
  createdAt: string;
};

export type InboxLook = {
  title: string | null;
  color: string | null;
  position: "left" | "right";
  greeting: string | null;
};

/** O que vem do navegador; os testes trocam tudo. */
export type ChatDeps = {
  fetch: typeof fetch;
  WebSocket: typeof WebSocket;
  storage: Pick<Storage, "getItem" | "setItem">;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  randomId: () => string;
};

export type ChatOptions = {
  root: HTMLElement;
  /** Origem da API (`https://api.exemplo.com`). */
  apiBase: string;
  publicKey: string;
  mode: "widget" | "page";
  deps?: Partial<ChatDeps>;
  /** Aparência da caixa, assim que a sessão volta. */
  onInbox?: (look: InboxLook) => void;
};

export type Chat = { ready: Promise<void>; destroy(): void };

const TOO_MANY = "Muitas mensagens, espere um pouco";
const SEND_FAILED = "Não foi possível enviar. Tente de novo.";
const OFFLINE = "Sem conexão com o atendimento. Tentando de novo…";
const MAX_BACKOFF_MS = 30_000;
const DEFAULT_ACCENT = "#2563eb";

/** Chave do token no `localStorage`, uma por caixa. */
export function storageKey(publicKey: string): string {
  return `botbot:visitante:${publicKey}`;
}

function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  // Página sem HTTPS: v4 montado à mão.
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** `localStorage` pode não existir ou recusar (modo privado, cookies bloqueados). */
function safeStorage(): Pick<Storage, "getItem" | "setItem"> {
  const memory = new Map<string, string>();
  const fallback = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
  };
  try {
    const s = globalThis.localStorage;
    if (!s) return fallback;
    return {
      getItem: (k) => {
        try {
          return s.getItem(k);
        } catch {
          return fallback.getItem(k);
        }
      },
      setItem: (k, v) => {
        try {
          s.setItem(k, v);
        } catch {
          fallback.setItem(k, v);
        }
      },
    };
  } catch {
    return fallback;
  }
}

function defaultDeps(): ChatDeps {
  return {
    fetch: (...args) => globalThis.fetch(...args),
    WebSocket: globalThis.WebSocket,
    storage: safeStorage(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id as number),
    randomId: uuid,
  };
}

/**
 * Janela de conversa do visitante (widget e página pública usam a mesma). Abre a sessão (o token
 * fica no `localStorage` e vai só no cabeçalho `X-Visitor-Token`), mostra o histórico, ouve o
 * WebSocket público e, a cada reconexão, busca o que perdeu com `after=`. Todo texto entra por
 * `textContent`.
 */
export function mountChat(opts: ChatOptions): Chat {
  const deps: ChatDeps = { ...defaultDeps(), ...opts.deps };
  const api = opts.apiBase.replace(/\/+$/, "");
  const key = opts.publicKey;
  const base = `${api}/api/public/chat/${encodeURIComponent(key)}`;
  const wsUrl = `${api.replace(/^http/, "ws")}/api/public/ws?inbox=${encodeURIComponent(key)}`;

  let token = deps.storage.getItem(storageKey(key));
  let socket: WebSocket | null = null;
  let retryTimer: unknown = null;
  let attempts = 0;
  let stopped = false;
  /** Último `createdAt` vindo do servidor (o relógio do visitante não entra). */
  let lastSeen: string | null = null;
  const seen = new Set<string>();

  const title = el("h2", { class: "bb-title" });
  const list = el("ol", { class: "bb-list", role: "log", "aria-live": "polite" });
  const status = el("p", { class: "bb-status", role: "status" });
  const input = el("textarea", {
    rows: "1",
    maxlength: "4000",
    "aria-label": "Sua mensagem",
    placeholder: "Escreva sua mensagem",
  });
  const trap = el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off" });
  const button = el("button", { type: "submit" }, ["Enviar"]);
  const form = el("form", { class: "bb-form" }, [
    el("div", { class: "bb-trap", "aria-hidden": "true" }, [
      el("label", {}, ["Deixe este campo em branco", trap]),
    ]),
    input,
    button,
  ]);
  const head = el("header", { class: "bb-head" }, [title]);
  const box = el("div", { class: `bb-chat bb-${opts.mode}` }, [head, list, status, form]);
  opts.root.append(box);

  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "content-type": "application/json" } : {}),
    ...(token ? { "x-visitor-token": token } : {}),
  });

  function bubble(direction: "in" | "out", text: string) {
    const item = el("li", { class: `bb-msg bb-${direction}` }, [text]);
    list.append(item);
    item.scrollIntoView?.({ block: "end" });
  }

  function addMessage(m: VisitorMessage) {
    if (!m || typeof m.id !== "string" || seen.has(m.id)) return;
    seen.add(m.id);
    if (typeof m.createdAt === "string" && (!lastSeen || m.createdAt > lastSeen)) {
      lastSeen = m.createdAt;
    }
    if (typeof m.text === "string" && m.text.length > 0) {
      bubble(m.direction === "in" ? "in" : "out", m.text);
    }
  }

  async function session() {
    const res = await deps.fetch(`${base}/session`, { method: "POST", headers: headers(false) });
    if (!res.ok) throw new Error(`sessão ${res.status}`);
    const body = (await res.json()) as { visitorToken: string; inbox: InboxLook };
    token = body.visitorToken;
    deps.storage.setItem(storageKey(key), token);
    const look = body.inbox;
    title.textContent = look.title ?? "Atendimento";
    box.style.setProperty("--bb-accent", safeColor(look.color, DEFAULT_ACCENT));
    if (look.greeting) bubble("out", look.greeting);
    opts.onInbox?.(look);
  }

  async function fetchMessages(after: string | null) {
    const query = after ? `?after=${encodeURIComponent(after)}` : "";
    const res = await deps.fetch(`${base}/messages${query}`, { headers: headers(false) });
    if (!res.ok) return;
    const body = (await res.json()) as { messages?: VisitorMessage[] };
    for (const m of body.messages ?? []) addMessage(m);
  }

  function scheduleReconnect() {
    if (stopped) return;
    const delay = Math.min(1000 * 2 ** attempts, MAX_BACKOFF_MS);
    attempts++;
    retryTimer = deps.setTimeout(connect, delay);
  }

  function connect() {
    if (stopped) return;
    const ws = new deps.WebSocket(wsUrl);
    socket = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));
    ws.onmessage = (ev: MessageEvent) => {
      let frame: { type?: string; payload?: VisitorMessage };
      try {
        frame = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (frame.type === "ready") {
        attempts = 0;
        if (status.textContent === OFFLINE) status.textContent = "";
        fetchMessages(lastSeen).catch(() => {});
      } else if (frame.type === "message" && frame.payload) {
        addMessage(frame.payload);
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (!stopped && attempts > 0) status.textContent = OFFLINE;
      scheduleReconnect();
    };
  }

  async function send(event: Event) {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || button.disabled) return;
    button.disabled = true;
    status.textContent = "";
    try {
      // Quem digita antes da sessão abrir espera o token; sem ele a API recusaria a mensagem.
      if (!token) await ready;
      if (!token) {
        status.textContent = SEND_FAILED;
        return;
      }
      const res = await deps.fetch(`${base}/messages`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({ text, website: trap.value, clientId: deps.randomId() }),
      });
      if (res.status === 201) {
        const body = (await res.json()) as { messageId: string };
        input.value = "";
        if (!seen.has(body.messageId)) {
          seen.add(body.messageId);
          bubble("in", text);
        }
      } else if (res.status === 204) {
        input.value = "";
      } else if (res.status === 429) {
        const body = (await res.json().catch(() => ({}))) as { message?: unknown };
        status.textContent = typeof body.message === "string" ? body.message : TOO_MANY;
      } else {
        status.textContent = SEND_FAILED;
      }
    } catch {
      status.textContent = SEND_FAILED;
    } finally {
      button.disabled = false;
    }
  }

  form.addEventListener("submit", (e) => void send(e));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit?.();
    }
  });

  /** Sessão e histórico; falha (rede, API fora) tenta de novo com a mesma espera crescente. */
  async function start(): Promise<void> {
    try {
      await session();
      await fetchMessages(null);
    } catch {
      if (stopped) return;
      status.textContent = OFFLINE;
      const delay = Math.min(1000 * 2 ** attempts, MAX_BACKOFF_MS);
      attempts++;
      retryTimer = deps.setTimeout(() => void start(), delay);
      return;
    }
    attempts = 0;
    if (status.textContent === OFFLINE) status.textContent = "";
    connect();
  }
  const ready = start();

  return {
    ready,
    destroy() {
      stopped = true;
      if (retryTimer !== null) deps.clearTimeout(retryTimer);
      socket?.close();
      socket = null;
      box.remove();
    },
  };
}

import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createGuardedFetch, type LookupAll, UnsafeBaseUrlError } from "../providers/ssrf.ts";
import { HTTP_TOOL_MAX_RESPONSE_BYTES, ResponseTooLargeError } from "./limits.ts";
import { findCause } from "./shared.ts";
import { hostAllowed } from "./template.ts";
import type { ConnectorToolErrorCode, McpServerDef, McpToolInfo } from "./types.ts";

/** Tempo total de `listMcpTools` e da abertura de uma sessão (P6-7). */
export const MCP_LIST_TIMEOUT_MS = 15_000;
/** Páginas de `tools/list` lidas no máximo. */
const MAX_LIST_PAGES = 20;
/** Espera máxima pelo DELETE que encerra a sessão no servidor. */
const CLOSE_WAIT_MS = 2_000;

export type McpClientDeps = {
  /** Fetch base; o padrão é o protegido no modo estrito. Só testes trocam. */
  fetch?: typeof fetch;
  /** DNS do fetch padrão (só testes trocam). */
  lookup?: LookupAll;
  /** Tempo total de `listMcpTools` (padrão 15 s). */
  listTimeoutMs?: number;
};

/**
 * Falha ao falar com um servidor MCP: código P6-5 e mensagem curta em pt-BR. Nunca leva o
 * cabeçalho de autenticação nem o texto devolvido pelo servidor.
 */
export class McpConnectionError extends Error {
  override name = "McpConnectionError";
  readonly code: ConnectorToolErrorCode;
  readonly status?: number;
  constructor(code: ConnectorToolErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export class McpTimeout extends Error {
  override name = "McpTimeout";
}
class CrossOriginError extends Error {
  override name = "CrossOriginError";
}
class SessionClosed extends Error {
  override name = "SessionClosed";
}

/** O que o fetch da sessão observou: usado para dar o código certo sem ler a mensagem do SDK. */
export type SessionState = {
  blocked: boolean;
  crossOrigin: boolean;
  tooLarge: boolean;
  authStatus: number | null;
  errorStatus: number | null;
  /** Operações em andamento: abortadas quando a sessão estoura o limite ou fecha. */
  inflight: Set<AbortController>;
};

export type McpSession = {
  client: Client;
  state: SessionState;
  close(): Promise<void>;
};

const NULL_BODY = new Set([101, 204, 205, 304]);

/**
 * Limita o corpo a `max` bytes. Em `text/event-stream` (`sse`), conta por mensagem: zera na linha
 * em branco que fecha cada evento, para o fluxo longo da sessão não estourar por acumular. Em
 * qualquer outro tipo (JSON...), conta o corpo inteiro: linha em branco não zera nada. Passou: erro
 * no fluxo (a origem é cancelada, a conexão fecha) e `onTrip`.
 */
function limitMessages(
  body: ReadableStream<Uint8Array>,
  max: number,
  sse: boolean,
  onTrip: () => void,
): ReadableStream<Uint8Array> {
  let since = 0;
  let lf = false;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) {
        for (const b of chunk) {
          if (sse) {
            if (b === 10) {
              if (lf) {
                since = 0;
                lf = false;
                continue;
              }
              lf = true;
            } else if (b !== 13) {
              lf = false;
            }
          }
          if (++since > max) {
            onTrip();
            ctrl.error(new ResponseTooLargeError());
            return;
          }
        }
        ctrl.enqueue(chunk);
      },
    }),
  );
}

/** `text/event-stream`, sem os parâmetros e sem diferenciar maiúsculas. */
const isEventStream = (res: Response) =>
  (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ===
  "text/event-stream";

const urlOf = (input: string | URL | Request): URL =>
  new URL(input instanceof Request ? input.url : String(input));

/**
 * Fetch da sessão: só a origem cadastrada (inclusive o POST no endpoint anunciado pelo SSE), por cima
 * do fetch estrito (SSRF + DNS fixado), com o limite de 256 KB por mensagem.
 */
function sessionFetch(base: typeof fetch, origin: string, state: SessionState): typeof fetch {
  const trip = (err: Error) => {
    for (const ac of state.inflight) ac.abort(err);
  };
  const f = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (urlOf(input).origin !== origin) {
      state.crossOrigin = true;
      throw new CrossOriginError("origem diferente da cadastrada");
    }
    let res: Response;
    try {
      res = await base(input, init);
    } catch (err) {
      if (findCause(err, UnsafeBaseUrlError)) state.blocked = true;
      throw err;
    }
    const method = (init?.method ?? "GET").toUpperCase();
    if (res.status === 401 || res.status === 403) state.authStatus = res.status;
    // 405 no GET é o servidor dizendo que não abre fluxo SSE avulso: normal no streamable_http.
    else if (res.status >= 400 && !(res.status === 405 && method === "GET")) {
      state.errorStatus = res.status;
    }
    if (!res.body || NULL_BODY.has(res.status)) return res;
    const body = limitMessages(res.body, HTTP_TOOL_MAX_RESPONSE_BYTES, isEventStream(res), () => {
      state.tooLarge = true;
      trip(new ResponseTooLargeError());
    });
    return new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
  return f as typeof fetch;
}

/** Rejeita quando `signal` aborta (com o motivo dele), sem esperar a promessa. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Código e mensagem pt-BR de uma falha (nunca a mensagem do SDK, que pode ecoar o servidor). */
export function classifyMcpError(
  err: unknown,
  state: SessionState | null,
  signal?: AbortSignal,
): McpConnectionError {
  if (err instanceof McpConnectionError) return err;
  if (err instanceof McpTimeout || signal?.reason instanceof McpTimeout) {
    return new McpConnectionError("tempo_esgotado", "o servidor MCP não respondeu a tempo");
  }
  const message = err instanceof Error ? err.message : "";
  if (
    state?.crossOrigin ||
    findCause(err, CrossOriginError) ||
    /Endpoint origin does not match/.test(message)
  ) {
    return new McpConnectionError(
      "endereco_nao_permitido",
      "o servidor MCP indicou um endereço de outra origem",
    );
  }
  if (state?.blocked || findCause(err, UnsafeBaseUrlError)) {
    return new McpConnectionError(
      "endereco_nao_permitido",
      "o endereço aponta para uma rede interna ou não permitida",
    );
  }
  if (state?.tooLarge || findCause(err, ResponseTooLargeError)) {
    return new McpConnectionError("resposta_grande_demais", "a resposta passou de 256 KB");
  }
  if (state?.authStatus) {
    return new McpConnectionError(
      "falha_http",
      `o servidor MCP recusou a autenticação (status ${state.authStatus})`,
      state.authStatus,
    );
  }
  if (state?.errorStatus) {
    return new McpConnectionError(
      "falha_http",
      `o servidor MCP respondeu com status ${state.errorStatus}`,
      state.errorStatus,
    );
  }
  return new McpConnectionError("falha_http", "não foi possível falar com o servidor MCP");
}

/** Confere a URL cadastrada antes de qualquer requisição. */
export function checkServerUrl(def: McpServerDef): URL {
  let url: URL;
  try {
    url = new URL(def.url);
  } catch {
    throw new McpConnectionError("falha_http", "a URL do servidor MCP é inválida");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new McpConnectionError("falha_http", "a URL do servidor MCP precisa ser http ou https");
  }
  if (def.allowedHosts && !hostAllowed(url.hostname, def.allowedHosts)) {
    throw new McpConnectionError(
      "dominio_nao_permitido",
      "o endereço não está na lista de domínios permitidos do conector",
    );
  }
  return url;
}

/**
 * Abre uma sessão MCP pelo fetch estrito. Falhou ou `signal` abortou: fecha o transporte (nada
 * pendurado, inclusive o EventSource que tentaria reconectar) e lança `McpConnectionError`.
 */
export async function openMcpSession(
  def: McpServerDef,
  deps: McpClientDeps,
  signal: AbortSignal,
): Promise<McpSession> {
  const url = checkServerUrl(def);
  const state: SessionState = {
    blocked: false,
    crossOrigin: false,
    tooLarge: false,
    authStatus: null,
    errorStatus: null,
    inflight: new Set(),
  };
  const base =
    deps.fetch ??
    createGuardedFetch({ allowPrivate: false, ...(deps.lookup ? { lookup: deps.lookup } : {}) });
  const opts = {
    fetch: sessionFetch(base, url.origin, state),
    ...(def.authHeader ? { requestInit: { headers: { Authorization: def.authHeader } } } : {}),
  };
  const transport =
    def.transport === "sse"
      ? new SSEClientTransport(url, opts)
      : new StreamableHTTPClientTransport(url, opts);
  const client = new Client({ name: "botbot", version: "1.0.0" });
  // Erros do transporte já chegam pela promessa da operação; sem isto o SDK só repassa ao console.
  client.onerror = () => {};

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const ac of state.inflight) ac.abort(new SessionClosed());
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
      const wait = new AbortController();
      const timer = setTimeout(() => wait.abort(new McpTimeout()), CLOSE_WAIT_MS);
      await untilAborted(transport.terminateSession(), wait.signal).catch(() => {});
      clearTimeout(timer);
    }
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  };

  const opening = new AbortController();
  const relay = () => opening.abort(signal.reason);
  signal.addEventListener("abort", relay, { once: true });
  if (signal.aborted) relay();
  state.inflight.add(opening);
  try {
    await untilAborted(
      client.connect(transport, { signal: opening.signal, timeout: MCP_LIST_TIMEOUT_MS }),
      opening.signal,
    );
    return { client, state, close };
  } catch (err) {
    const failure = classifyMcpError(err, state, opening.signal);
    await close();
    throw failure;
  } finally {
    state.inflight.delete(opening);
    signal.removeEventListener("abort", relay);
  }
}

/**
 * Lista as ferramentas do servidor (ao salvar o conector). Tudo em até 15 s; a sessão é encerrada
 * no fim. Lança `McpConnectionError` com mensagem clara e sem o cabeçalho de autenticação.
 */
export async function listMcpTools(
  def: McpServerDef,
  deps: McpClientDeps = {},
): Promise<McpToolInfo[]> {
  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(new McpTimeout()),
    deps.listTimeoutMs ?? MCP_LIST_TIMEOUT_MS,
  );
  let session: McpSession | null = null;
  try {
    session = await openMcpSession(def, deps, ac.signal);
    session.state.inflight.add(ac);
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const res = await untilAborted(
        session.client.listTools(cursor ? { cursor } : undefined, {
          signal: ac.signal,
          timeout: MCP_LIST_TIMEOUT_MS,
        }),
        ac.signal,
      );
      for (const t of res.tools) {
        tools.push({
          name: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema as Record<string, unknown>,
        });
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    return tools;
  } catch (err) {
    throw classifyMcpError(err, session?.state ?? null, ac.signal);
  } finally {
    clearTimeout(timer);
    await session?.close();
  }
}

const keyOf = (def: McpServerDef) =>
  createHash("sha256")
    .update(`${def.transport}\0${def.url}\0${def.authHeader ?? ""}`)
    .digest("hex");

const turnOver = () => new McpConnectionError("falha_http", "o turno já terminou");

type Opening = {
  key: string;
  ac: AbortController;
  /** Chamadas que ainda esperam esta abertura; `null` = alguma espera sem prazo. */
  waiting: number | null;
};

/**
 * Sessões MCP de um turno: abre uma por servidor na primeira chamada e reusa nas seguintes.
 * `closeAll()` no fim do turno aborta as aberturas pendentes e encerra todas as sessões
 * (idempotente); depois dele nada novo abre.
 */
export class McpSessionPool {
  #sessions = new Map<string, Promise<McpSession>>();
  /** Aberturas em andamento: abortadas no `closeAll()` ou quando ninguém mais espera por elas. */
  #opening = new Map<Promise<McpSession>, Opening>();
  #closed = false;

  readonly #deps: McpClientDeps;

  constructor(deps: McpClientDeps = {}) {
    this.#deps = deps;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Sessões abertas ou abrindo. */
  get size(): number {
    return this.#sessions.size;
  }

  /**
   * Sessão do servidor (abre na primeira vez). `signal` é o prazo de quem chama: abortou, a espera
   * rejeita com o motivo dele e, se ninguém mais espera a mesma abertura, a abertura é abortada
   * (fecha a conexão em vez de deixá-la pendurada até o limite de 15 s).
   */
  acquire(def: McpServerDef, signal?: AbortSignal): Promise<McpSession> {
    if (this.#closed) return Promise.reject(turnOver());
    const key = keyOf(def);
    let session = this.#sessions.get(key);
    if (!session) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(new McpTimeout()), MCP_LIST_TIMEOUT_MS);
      const opening: Promise<McpSession> = openMcpSession(def, this.#deps, ac.signal)
        .then(async (s) => {
          if (this.#closed) {
            await s.close();
            throw turnOver();
          }
          return s;
        })
        .finally(() => {
          clearTimeout(timer);
          this.#opening.delete(opening);
        });
      opening.catch(() => {
        if (this.#sessions.get(key) === opening) this.#sessions.delete(key);
      });
      this.#opening.set(opening, { key, ac, waiting: 0 });
      this.#sessions.set(key, opening);
      session = opening;
    }
    return this.#wait(session, signal);
  }

  #wait(session: Promise<McpSession>, signal?: AbortSignal): Promise<McpSession> {
    const opening = this.#opening.get(session);
    if (!opening) return signal ? untilAborted(session, signal) : session;
    if (!signal) {
      opening.waiting = null;
      return session;
    }
    if (signal.aborted) return Promise.reject(signal.reason);
    if (opening.waiting !== null) opening.waiting++;
    const onAbort = () => {
      if (opening.waiting === null) return;
      opening.waiting--;
      if (opening.waiting > 0) return;
      // ninguém mais espera: aborta e já tira do pool, para a próxima chamada abrir outra
      if (this.#sessions.get(opening.key) === session) this.#sessions.delete(opening.key);
      opening.ac.abort(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const settled = () => signal.removeEventListener("abort", onAbort);
    session.then(settled, settled);
    return untilAborted(session, signal);
  }

  /** Tira a sessão do pool e encerra (depois de tempo esgotado ou fluxo quebrado). */
  async discard(def: McpServerDef, session: McpSession): Promise<void> {
    const key = keyOf(def);
    const current = this.#sessions.get(key);
    if (current) {
      const same = await current.then(
        (s) => s === session,
        () => false,
      );
      if (same && this.#sessions.get(key) === current) this.#sessions.delete(key);
    }
    await session.close();
  }

  async closeAll(): Promise<void> {
    this.#closed = true;
    for (const { ac } of this.#opening.values()) ac.abort(turnOver());
    const all = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.allSettled(all.map((p) => p.then((s) => s.close())));
  }
}

import type { Writable } from "node:stream";
import { createProvider as defaultCreateProvider, fakeAgentProvider } from "@botbot/agent";
import type { MasterKeys } from "@botbot/core";
import type { Db } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import { type Embedder, workspaceEmbedder } from "@botbot/knowledge";
import { createValkey, eventsChannel, subscribeEvents } from "@botbot/queue";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import { createAuth } from "./auth.ts";
import type { Env } from "./env.ts";
import { createLogger } from "./logger.ts";
import { sessionPlugin } from "./plugins/session.ts";
import { createHub, type Hub } from "./realtime/hub.ts";
import { attendantRoutes } from "./routes/attendants.ts";
import { authRoutes } from "./routes/auth.ts";
import { cliUpdateRoutes } from "./routes/cli-updates.ts";
import { embeddingRoutes } from "./routes/embedding.ts";
import { faqRoutes } from "./routes/faqs.ts";
import { knowledgeSourceRoutes } from "./routes/knowledge-sources.ts";
import { meRoutes } from "./routes/me.ts";
import { playgroundRoutes } from "./routes/playground.ts";
import { providerRoutes } from "./routes/providers.ts";
import { setupRoutes } from "./routes/setup.ts";
import { subscriptionRoutes } from "./routes/subscriptions.ts";
import { workspaceRoutes } from "./routes/workspace.ts";
import { wsRoutes } from "./routes/ws.ts";
import { type CliUpdater, createCliUpdater } from "./services/cli-updates.ts";
import type { Enqueue, UrlLookup } from "./services/knowledge.ts";
import {
  createSubscriptionManager,
  type SubscriptionManager,
} from "./services/subscription-login.ts";

export type ServerDeps = {
  db: Db;
  keys: MasterKeys;
  env: Env;
  /** Destino dos logs (padrão: stdout). Usado nos testes para inspecionar a saída. */
  logStream?: Writable;
  /** Intervalo do `: ping` da janela de teste (padrão 15 s; menor nos testes). */
  playgroundPingMs?: number;
  /** Troca o resolvedor de embeddings do workspace (testes). */
  embedderFor?: (
    workspaceId: string,
    candidate?: { providerId: string | null; model: string },
  ) => Promise<Embedder>;
  /** Armazenamento dos arquivos das fontes. */
  files: FileStore;
  /** Fila de indexação (`index-source`, `index-entry`, `reindex-workspace`). */
  enqueue: Enqueue;
  /** Troca a resolução de DNS da checagem de URL de fontes (testes). */
  urlLookup?: UrlLookup;
  /**
   * Login e status das assinaturas (Claude/ChatGPT). Padrão: gerenciador com os binários
   * fixados (ou `CLAUDE_BIN`/`CODEX_BIN`) e o relógio do sistema; os testes injetam o relógio.
   */
  subscriptions?: SubscriptionManager;
  /** Atualização dos CLIs das assinaturas. Padrão: registro `NPM_REGISTRY_URL` e `npm` do PATH. */
  cliUpdater?: CliUpdater;
  /** Troca a fábrica de provedores (testes). Padrão: `createProvider` do `@botbot/agent`. */
  createProvider?: typeof defaultCreateProvider;
  /** Tempo real (WebSocket). Tudo opcional; os testes trocam o canal e encurtam os prazos. */
  realtime?: {
    /** Conexão base do Valkey (a inscrição usa `duplicate()`). Padrão: `VALKEY_URL`, aberta no primeiro socket. */
    valkey?: Parameters<typeof subscribeEvents>[0];
    /** Canal dos eventos (padrão `botbot:events`). */
    eventsChannel?: string;
    /** Intervalo do ping (padrão 25 s). */
    pingMs?: number;
    /** Prazo do quadro de auth do visitante (padrão 5 s). */
    authTimeoutMs?: number;
  };
};

/** Quadros recebidos de até 4 KB (ruling R-P); o painel não manda nada. */
const WS_MAX_PAYLOAD = 4 * 1024;

declare module "fastify" {
  interface FastifyInstance {
    /** Hub de tempo real do processo (estatísticas usadas nos testes). */
    realtime: Pick<Hub, "stats">;
  }
}

/** Monta o servidor sem ler `process.env`: tudo chega por `deps`. */
export function buildServer(deps: ServerDeps): FastifyInstance {
  const { db, env } = deps;
  // Desligado por padrão: `request.ip` é o IP da conexão (ver TRUST_PROXY em env.ts).
  // Número de saltos: com 1, `request.ip` é a entrada mais à direita do X-Forwarded-For.
  const hops = env.TRUST_PROXY;
  const trustProxy: FastifyServerOptions["trustProxy"] =
    typeof hops === "number" ? (_addr: string, i: number) => i < hops : hops;
  const app = Fastify({ loggerInstance: createLogger(env, deps.logStream), trustProxy });
  const auth = createAuth({ db, env, log: app.log });

  // 5xx: resposta genérica; o erro vai para o log pelo serializer seguro (sem SQL/parâmetros).
  app.setErrorHandler((err: FastifyError, request, reply) => {
    const status = typeof err.statusCode === "number" ? err.statusCode : 500;
    // JSON malformado: mensagem fixa (a do parser poderia ecoar trechos do corpo).
    if (
      err.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
      err.code === "FST_ERR_CTP_INVALID_JSON" ||
      (status === 400 && err instanceof SyntaxError)
    ) {
      return reply.code(400).send({ error: "invalid_json" });
    }
    if (status < 500) {
      return reply.code(status).send({ error: err.code ?? "bad_request", message: err.message });
    }
    request.log.error({ err }, "request failed");
    return reply.code(500).send({ error: "internal_error" });
  });

  app.register(cors, {
    origin: [env.WEB_URL],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  // Antes da sessão: os ganchos do plugin precisam valer também para a recusa 401 do upgrade
  // (senão o socket da recusa fica aberto e segura o encerramento da API).
  app.register(websocket, {
    options: { maxPayload: WS_MAX_PAYLOAD },
    errorHandler: (err, socket, request) => {
      request.log.debug({ errorType: err.name }, "erro no websocket");
      socket.terminate();
    },
  });
  app.register(sessionPlugin, { auth, db, webUrl: env.WEB_URL });
  app.register(authRoutes, { auth, env });
  app.register(setupRoutes, { db, auth, env });
  app.register(meRoutes);
  app.register(workspaceRoutes, { db });
  const subscriptions =
    deps.subscriptions ??
    createSubscriptionManager({
      dataDir: env.BOTBOT_DATA_DIR,
      claudeBin: env.CLAUDE_BIN,
      codexBin: env.CODEX_BIN,
    });
  // Nenhum processo de login sobrevive ao servidor.
  app.addHook("onClose", async () => subscriptions.shutdown());
  const baseProvider = deps.createProvider ?? defaultCreateProvider;
  // R4 (só NODE_ENV=test, conferido em env.ts): o turno das assinaturas usa o provedor-agente
  // falso; status e versão continuam vindo dos CLIs (falsos) por CLAUDE_BIN/CODEX_BIN.
  const makeProvider: typeof defaultCreateProvider =
    env.AGENT_SUBSCRIPTIONS_FAKE && env.NODE_ENV === "test"
      ? (rec, providerOpts) =>
          rec.kind === "claude_subscription" || rec.kind === "chatgpt_subscription"
            ? fakeAgentProvider()
            : baseProvider(rec, providerOpts)
      : baseProvider;
  app.register(providerRoutes, {
    db,
    keys: deps.keys,
    env,
    subscriptions,
    createProvider: makeProvider,
  });
  app.register(subscriptionRoutes, { db, subscriptions });
  app.register(cliUpdateRoutes, {
    updater:
      deps.cliUpdater ??
      createCliUpdater({
        dataDir: env.BOTBOT_DATA_DIR,
        registryUrl: env.NPM_REGISTRY_URL,
        npmBin: env.NPM_BIN,
      }),
  });
  app.register(attendantRoutes, { db });
  const embedderFor =
    deps.embedderFor ??
    ((workspaceId: string, candidate?: { providerId: string | null; model: string }) =>
      workspaceEmbedder(
        {
          db,
          keys: deps.keys,
          nodeEnv: env.NODE_ENV,
          ollamaUrl: env.OLLAMA_URL,
          embeddingsFake: env.EMBEDDINGS_FAKE,
        },
        workspaceId,
        candidate,
      ));
  const queueDeps = { db, files: deps.files, enqueue: deps.enqueue };
  app.register(faqRoutes, queueDeps);
  app.register(knowledgeSourceRoutes, {
    ...queueDeps,
    ...(deps.urlLookup ? { lookup: deps.urlLookup } : {}),
  });
  app.register(embeddingRoutes, { db, enqueue: deps.enqueue, embedderFor });
  const rt = deps.realtime ?? {};
  let ownValkey: ReturnType<typeof createValkey> | null = null;
  const hub = createHub({
    db,
    log: app.log,
    ...(rt.pingMs !== undefined ? { pingMs: rt.pingMs } : {}),
    subscribe: (handler) => {
      if (!rt.valkey && !ownValkey) ownValkey = createValkey(env.VALKEY_URL);
      const base = rt.valkey ?? ownValkey;
      if (!base) throw new Error("Valkey indisponível");
      return subscribeEvents(base, handler, rt.eventsChannel ?? eventsChannel(), (err) =>
        app.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "erro na inscrição de eventos",
        ),
      );
    },
  });
  app.decorate("realtime", { stats: () => hub.stats() });
  // Antes do `preClose` do @fastify/websocket (que fecha o resto sem código): os sockets do hub
  // saem com 1001, depois a inscrição e o timer.
  app.addHook("preClose", async () => {
    await hub.close();
    if (ownValkey) await ownValkey.quit().catch(() => ownValkey?.disconnect());
  });
  app.register(wsRoutes, {
    db,
    hub,
    webUrl: env.WEB_URL,
    ...(rt.authTimeoutMs !== undefined ? { authTimeoutMs: rt.authTimeoutMs } : {}),
  });
  app.register(playgroundRoutes, {
    db,
    keys: deps.keys,
    env,
    embedderFor,
    subscriptions,
    createProvider: makeProvider,
    ...(deps.playgroundPingMs !== undefined ? { pingIntervalMs: deps.playgroundPingMs } : {}),
  });

  return app;
}

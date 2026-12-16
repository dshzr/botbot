import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createProvider as defaultCreateProvider, fakeAgentProvider } from "@botbot/agent";
import type { MasterKeys } from "@botbot/core";
import type { Db } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import { type Embedder, workspaceEmbedder } from "@botbot/knowledge";
import {
  closePipelineQueues,
  createPipelineQueues,
  createValkey,
  eventsChannel,
  type PipelineQueues,
  subscribeEvents,
  valkeyEnvPrefix,
  whatsappCommandsChannel,
  whatsappTestChannel,
} from "@botbot/queue";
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
import { connectorRoutes } from "./routes/connectors.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { copilotRoutes } from "./routes/copilot.ts";
import { embeddingRoutes } from "./routes/embedding.ts";
import { faqRoutes } from "./routes/faqs.ts";
import { inboxRoutes } from "./routes/inboxes.ts";
import { knowledgeSourceRoutes } from "./routes/knowledge-sources.ts";
import { mcpRoutes } from "./routes/mcp.ts";
import { meRoutes } from "./routes/me.ts";
import { mediaRoutes } from "./routes/media.ts";
import { playgroundRoutes } from "./routes/playground.ts";
import { providerRoutes } from "./routes/providers.ts";
import { publicChatRoutes } from "./routes/public-chat.ts";
import { quickReplyRoutes } from "./routes/quick-replies.ts";
import { setupRoutes } from "./routes/setup.ts";
import { subscriptionRoutes } from "./routes/subscriptions.ts";
import { whatsappRoutes } from "./routes/whatsapp.ts";
import { workspaceRoutes } from "./routes/workspace.ts";
import { wsRoutes } from "./routes/ws.ts";
import { type CliUpdater, createCliUpdater } from "./services/cli-updates.ts";
import type { ApiPipelineDeps, ApiQueues } from "./services/conversations.ts";
import type { CopilotAccess } from "./services/copilot/access.ts";
import type { CopilotRunner } from "./services/copilot/runner.ts";
import { dbCopilotAccess } from "./services/copilot-credentials.ts";
import { copilotCatalog } from "./services/copilot-tools/catalog.ts";
import { createInternalSessions, type InternalSessions } from "./services/copilot-tools/inject.ts";
import type { CopilotTool } from "./services/copilot-tools/types.ts";
import type { Enqueue, UrlLookup } from "./services/knowledge.ts";
import {
  createSubscriptionManager,
  type SubscriptionManager,
} from "./services/subscription-login.ts";
import { createVisitorLimits, type VisitorLimitsOptions } from "./services/visitor-limits.ts";

export type ServerDeps = {
  db: Db;
  keys: MasterKeys;
  env: Env;
  /** Destino dos logs (padrão: stdout). Usado nos testes para inspecionar a saída. */
  logStream?: Writable;
  /** Intervalo do `: ping` da janela de teste (padrão 15 s; menor nos testes). */
  playgroundPingMs?: number;
  /** MCP interno do Copiloto: limite por credencial e minuto (padrão 120; testes baixam). */
  mcpRateLimitPerMin?: number;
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
  /**
   * Fetch das ferramentas de conector (Playground, teste de ferramenta e descoberta MCP). Testes:
   * endereços de teste liberados. Padrão: o protegido no modo estrito.
   */
  connectorFetch?: typeof fetch;
  /** Tempo real (WebSocket). Tudo opcional; os testes trocam o canal e encurtam os prazos. */
  realtime?: {
    /**
     * Conexão de comandos do Valkey (a inscrição usa `duplicate()`; widget publica eventos e
     * conta limites nela). Padrão: `VALKEY_URL`, aberta no primeiro uso.
     */
    valkey?: ReturnType<typeof createValkey>;
    /** Canal dos eventos (padrão `botbot:events`). */
    eventsChannel?: string;
    /** Intervalo do ping (padrão 25 s). */
    pingMs?: number;
    /** Prazo do quadro de auth do visitante (padrão 5 s). */
    authTimeoutMs?: number;
  };
  /**
   * Widget e página pública. Usam a mesma conexão do Valkey do tempo real (`realtime.valkey`,
   * ou `VALKEY_URL` aberta no primeiro uso) para os limites e os eventos.
   */
  publicChat?: {
    /** Prefixo das chaves dos limites (padrão `botbot`). */
    limitsPrefix?: string;
    /** Troca os limites (testes). */
    limits?: Omit<VisitorLimitsOptions, "valkey" | "prefix">;
    /** Pasta do `widget.js`/`page.js` (padrão: `apps/widget/dist`). */
    scriptsDir?: string;
  };
  /**
   * Atendimento (mensagens do widget, ações das conversas). Usa a conexão do Valkey do tempo real
   * e o mesmo canal de eventos.
   */
  pipeline?: {
    /** Filas do atendimento (padrão: as do worker, em `VALKEY_URL`, abertas no primeiro uso). */
    queues?: ApiQueues;
    /** Troca a janela de agrupamento de todas as caixas (testes). */
    groupingWindowMs?: number;
  };
  /** WhatsApp: canais dos comandos e do harness de teste (testes trocam pelo prefixo próprio). */
  whatsapp?: {
    /** Padrão `<prefixo>:whatsapp:commands`. */
    commandsChannel?: string;
    /** Padrão `<prefixo>:whatsapp:test`; só vale com `WHATSAPP_FAKE_SOCKET=1` e `NODE_ENV=test`. */
    testChannel?: string;
  };
  /** Copiloto do dono (Plano 8). Testes trocam o catálogo e encurtam os limites. */
  copilot?: {
    catalog?: readonly CopilotTool[];
    maxToolCalls?: number;
    timeoutMs?: number;
    /** Sessões internas das ferramentas (testes conferem que nada fica aberto). */
    sessions?: InternalSessions;
    onRunner?: (runner: CopilotRunner) => void;
    /** Ativação (P8-12). Padrão: credencial interna no banco (`dbCopilotAccess`). */
    access?: CopilotAccess;
  };
};

/** Saída do build do `@botbot/widget` no monorepo. */
const DEFAULT_SCRIPTS_DIR = fileURLToPath(new URL("../../widget/dist/", import.meta.url));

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
  const cp = deps.copilot ?? {};
  const internalSessions = cp.sessions ?? createInternalSessions();
  app.register(sessionPlugin, { auth, db, webUrl: env.WEB_URL, internal: internalSessions });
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
  /** Prefixo de ambiente dos canais pub/sub (`db<N>` ou `VALKEY_CHANNEL_PREFIX`). */
  const channelPrefix = valkeyEnvPrefix(env.VALKEY_URL, env.VALKEY_CHANNEL_PREFIX);
  const rt = deps.realtime ?? {};
  let ownValkey: ReturnType<typeof createValkey> | null = null;
  /** Conexão de comandos do processo (eventos, limites), aberta no primeiro uso. */
  const commandValkey = () => {
    if (rt.valkey) return rt.valkey;
    if (!ownValkey) ownValkey = createValkey(env.VALKEY_URL);
    return ownValkey;
  };
  const hub = createHub({
    db,
    log: app.log,
    ...(rt.pingMs !== undefined ? { pingMs: rt.pingMs } : {}),
    subscribe: (handler) => {
      return subscribeEvents(
        commandValkey(),
        handler,
        rt.eventsChannel ?? eventsChannel(channelPrefix),
        (err) =>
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
  const pc = deps.publicChat ?? {};
  const pl = deps.pipeline ?? {};
  let ownQueues: PipelineQueues | null = null;
  let limits: ReturnType<typeof createVisitorLimits> | null = null;
  let pipelineDeps: ApiPipelineDeps | null = null;
  app.addHook("preClose", async () => {
    await hub.close();
    if (ownQueues) await closePipelineQueues(ownQueues).catch(() => {});
    if (ownValkey) await ownValkey.quit().catch(() => ownValkey?.disconnect());
  });
  /** Banco, Valkey, filas e canal do atendimento, abertos no primeiro uso. */
  const pipeline = (): ApiPipelineDeps => {
    if (!pipelineDeps) {
      let queues = pl.queues;
      if (!queues) {
        ownQueues = createPipelineQueues(env.VALKEY_URL);
        queues = ownQueues;
      }
      pipelineDeps = {
        db,
        valkey: commandValkey(),
        queues,
        eventsChannel: rt.eventsChannel ?? eventsChannel(channelPrefix),
        log: app.log,
        now: () => new Date(),
        ...(pl.groupingWindowMs !== undefined
          ? { timing: { groupingWindowMs: pl.groupingWindowMs } }
          : {}),
      };
    }
    return pipelineDeps;
  };
  app.register(publicChatRoutes, {
    db,
    webUrl: env.WEB_URL,
    files: deps.files,
    scriptsDir: pc.scriptsDir ?? DEFAULT_SCRIPTS_DIR,
    limits: () => {
      limits ??= createVisitorLimits({
        ...pc.limits,
        valkey: commandValkey(),
        prefix: pc.limitsPrefix ?? "botbot",
      });
      return limits;
    },
    ingestDeps: pipeline,
  });
  const publicApiUrl =
    env.PUBLIC_API_URL ?? (env.NODE_ENV === "production" ? env.WEB_URL : env.API_URL);
  app.register(inboxRoutes, { db, pipeline, publicApiUrl });
  const wa = deps.whatsapp ?? {};
  app.register(whatsappRoutes, {
    db,
    pipeline,
    commandsChannel: wa.commandsChannel ?? whatsappCommandsChannel(channelPrefix),
    // Harness do E2E: sem a variável (conferida em env.ts), as rotas de teste nem existem.
    ...(env.WHATSAPP_FAKE_SOCKET && env.NODE_ENV === "test"
      ? { testChannel: wa.testChannel ?? whatsappTestChannel(channelPrefix) }
      : {}),
  });
  app.register(conversationRoutes, { db, pipeline });
  app.register(quickReplyRoutes, { db });
  app.register(mediaRoutes, { db, files: deps.files });
  app.register(wsRoutes, {
    db,
    hub,
    webUrl: env.WEB_URL,
    ...(rt.authTimeoutMs !== undefined ? { authTimeoutMs: rt.authTimeoutMs } : {}),
  });
  app.register(connectorRoutes, {
    db,
    keys: deps.keys,
    ...(deps.connectorFetch ? { connectorFetch: deps.connectorFetch } : {}),
  });
  app.register(copilotRoutes, {
    db,
    keys: deps.keys,
    env,
    createProvider: makeProvider,
    sessions: internalSessions,
    catalog: cp.catalog ?? copilotCatalog,
    emit: (workspaceId, frame) => hub.toOwners(workspaceId, frame),
    access: cp.access ?? dbCopilotAccess(db),
    ...(cp.maxToolCalls !== undefined ? { maxToolCalls: cp.maxToolCalls } : {}),
    ...(cp.timeoutMs !== undefined ? { timeoutMs: cp.timeoutMs } : {}),
    ...(cp.onRunner ? { onRunner: cp.onRunner } : {}),
  });
  app.register(playgroundRoutes, {
    db,
    keys: deps.keys,
    env,
    embedderFor,
    subscriptions,
    createProvider: makeProvider,
    ...(deps.connectorFetch ? { connectorFetch: deps.connectorFetch } : {}),
    ...(deps.playgroundPingMs !== undefined ? { pingIntervalMs: deps.playgroundPingMs } : {}),
  });

  app.register(mcpRoutes, {
    db,
    sessions: internalSessions,
    ...(deps.mcpRateLimitPerMin !== undefined ? { rateLimitPerMin: deps.mcpRateLimitPerMin } : {}),
  });

  return app;
}

import {
  type BotTool,
  buildConnectorTools,
  CHATGPT_NOT_CONNECTED_MESSAGE,
  type ChatMessage,
  CLAUDE_NOT_CONNECTED_MESSAGE,
  connectorToolSecrets,
  costUsd,
  type createProvider,
  McpSessionPool,
  type ModelInfo,
  type ModelProvider,
  ProviderConfigError,
  redactSecret,
  runTurn,
  sanitizeError,
  sanitizeSteps,
  type TurnResult,
} from "@botbot/agent";
import { type AttendantConfig, decryptSecret, type MasterKeys } from "@botbot/core";
import {
  type aiProviders,
  type Db,
  SUBSCRIPTION_KINDS,
  type SubscriptionKind,
  scoped,
} from "@botbot/db";
import {
  type Embedder,
  prepareKnowledge,
  type TurnKnowledge,
  workspaceEmbedder,
} from "@botbot/knowledge";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Env } from "../env.ts";
import { attendantService } from "../services/attendants.ts";
import { PARAM_OF, type SubscriptionManager } from "../services/subscription-login.ts";
import { IdParams, invalidBody, issuesOf, notFound, UUID } from "./common.ts";

type ProviderRow = typeof aiProviders.$inferSelect;

export const MAX_PLAYGROUND_MESSAGES = 50;
export const MAX_MESSAGE_CHARS = 20_000;
const MAX_IMAGES_PER_MESSAGE = 4;
/** Imagens chegam como `data:` URL; o corpo inteiro é limitado por `BODY_LIMIT`. */
const MAX_IMAGE_URL_CHARS = 12 * 1024 * 1024;
const BODY_LIMIT = 16 * 1024 * 1024;
const CONTEXT_TOKEN_BUDGET = 24_000;
const PREVIEW_CHARS = 200;
/** Tempo máximo da busca no FAQ (embedding da pergunta) antes de seguir sem trechos. */
const SEARCH_TIMEOUT_MS = 10_000;
const MAX_RUN_ERROR_CHARS = 500;
const TURN_FAILED_MESSAGE = "O modelo não respondeu; foi enviada a resposta padrão do atendente.";
const INTERNAL_ERROR_MESSAGE = "Erro interno ao executar o turno.";

/** Só imagem embutida: nenhuma URL remota chega ao modelo (o servidor a baixaria). */
const IMAGE_DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,[A-Za-z0-9+/=]+$/;
/** Comentário SSE enquanto o turno roda, para proxies não fecharem a conexão ociosa. */
export const DEFAULT_PING_INTERVAL_MS = 15_000;

const Message = z.object({
  role: z.enum(["contact", "attendant", "human"]),
  text: z.string().max(MAX_MESSAGE_CHARS),
  at: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  images: z
    .array(
      z
        .object({
          url: z.string().max(MAX_IMAGE_URL_CHARS).regex(IMAGE_DATA_URL, "use data:image/…;base64"),
          mediaType: z.string().max(100),
        })
        .refine((img) => IMAGE_DATA_URL.exec(img.url)?.[1] === img.mediaType, {
          path: ["mediaType"],
          message: "precisa ser o tipo da data URL",
        }),
    )
    .max(MAX_IMAGES_PER_MESSAGE)
    .optional(),
});

const PlaygroundBody = z.object({
  messages: z.array(Message).min(1).max(MAX_PLAYGROUND_MESSAGES),
  override: z
    .object({ providerId: z.string().regex(UUID), model: z.string().trim().min(1).max(200) })
    .optional(),
});

/**
 * Mensagens do contato depois da última resposta (do atendente ou de uma pessoa) são o bloco
 * novo; o resto é histórico.
 */
export function splitMessages(messages: ChatMessage[]): {
  history: ChatMessage[];
  incoming: ChatMessage[];
} {
  let i = messages.length;
  while (i > 0 && messages[i - 1]?.role === "contact") i--;
  return { history: messages.slice(0, i), incoming: messages.slice(i) };
}

/** Troca os segredos em todo texto do valor (passos vão ao navegador sem truncar). */
function redactDeep<T>(value: T, secrets: readonly (string | null)[]): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return secrets.reduce<string>((t, s) => redactSecret(t, s), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}

type Built = { row: ProviderRow; provider: ModelProvider; secret: string | null };

const notReady = (reply: FastifyReply) => reply.code(409).send({ error: "attendant_not_ready" });

const NOT_CONNECTED: Record<SubscriptionKind, string> = {
  claude_subscription: CLAUDE_NOT_CONNECTED_MESSAGE,
  chatgpt_subscription: CHATGPT_NOT_CONNECTED_MESSAGE,
};
const isSubscriptionKind = (kind: string): kind is SubscriptionKind =>
  (SUBSCRIPTION_KINDS as readonly string[]).includes(kind);

export async function playgroundRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    keys: MasterKeys;
    env: Env;
    pingIntervalMs?: number;
    embedderFor?: (workspaceId: string) => Promise<Embedder>;
    subscriptions: SubscriptionManager;
    createProvider: typeof createProvider;
    /** Fetch das ferramentas de conector (testes injetam um com endereços de teste). */
    connectorFetch?: typeof fetch;
  },
) {
  const { db, keys, env } = opts;
  const pingIntervalMs = opts.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;

  const resolveEmbedder =
    opts.embedderFor ??
    ((workspaceId: string) =>
      workspaceEmbedder(
        {
          db,
          keys,
          nodeEnv: env.NODE_ENV,
          ollamaUrl: env.OLLAMA_URL,
          embeddingsFake: env.EMBEDDINGS_FAKE,
        },
        workspaceId,
      ));

  /** Provedor do workspace com o segredo só em memória; ausente ou não permitido → null. */
  async function buildProvider(workspaceId: string, providerId: string): Promise<Built | null> {
    if (!UUID.test(providerId)) return null;
    const row = await scoped(db, workspaceId).providers.get(providerId);
    if (!row) return null;
    const secret = row.secretEnc ? decryptSecret(row.secretEnc, keys) : null;
    try {
      const provider = opts.createProvider(
        { id: row.id, workspaceId: row.workspaceId, kind: row.kind, baseUrl: row.baseUrl, secret },
        {
          nodeEnv: env.NODE_ENV,
          dataDir: env.BOTBOT_DATA_DIR,
          ...(env.CLAUDE_BIN ? { claudeBin: env.CLAUDE_BIN } : {}),
          ...(env.CODEX_BIN ? { codexBin: env.CODEX_BIN } : {}),
        },
      );
      return { row, provider, secret };
    } catch (err) {
      if (err instanceof ProviderConfigError) return null;
      throw err;
    }
  }

  app.post("/api/attendants/:id/playground", { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    const detail = await attendantService(db, workspaceId).get(params.data.id);
    if (!detail) return notFound(reply);

    const body = PlaygroundBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const { history, incoming } = splitMessages(body.data.messages);
    if (incoming.length === 0) {
      return invalidBody(reply, [
        { path: "messages", message: "a última mensagem precisa ser do contato" },
      ]);
    }

    const { attendant, version } = detail;
    const override = body.data.override;
    const providerId = override?.providerId ?? detail.config.model.providerId;
    const modelId = override?.model ?? detail.config.model.model;
    if (!providerId || !modelId) return notReady(reply);
    const principal = await buildProvider(workspaceId, providerId);
    if (!principal) return notReady(reply);
    const fallbackCfg = detail.config.model.fallback;
    const fallback = fallbackCfg ? await buildProvider(workspaceId, fallbackCfg.providerId) : null;
    const secrets: (string | null)[] = [principal.secret, fallback?.secret ?? null];
    const redact = (text: string) =>
      secrets.reduce<string>((t, s) => redactSecret(t, s), text).slice(0, MAX_RUN_ERROR_CHARS);

    const config: AttendantConfig = {
      ...detail.config,
      model: { ...detail.config.model, providerId, model: modelId },
    };

    // A partir daqui a resposta é um stream SSE (o Fastify não envia mais nada).
    reply.hijack();
    const headers: Record<string, string | number | string[]> = {};
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) headers[k] = v;
    reply.raw.writeHead(200, {
      ...headers,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (event: string, data: unknown) => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // "Parar" na janela ou aba fechada: cancela o turno no servidor (sem novas tentativas nem
    // reserva). Usa o `close` da resposta: o `close` de `request.raw` dispara assim que o corpo
    // é lido (Node ≥ 16), não quando a conexão cai.
    const disconnect = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableFinished) disconnect.abort();
    };
    reply.raw.on("close", onClose);

    const started = performance.now();
    let result: TurnResult | null = null;
    let failure: string | null = null;
    const ping = setInterval(() => {
      if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(": ping\n\n");
    }, pingIntervalMs);
    // FAQ: atendente sem FAQ não monta o embedder nem envia o evento `knowledge`.
    const hasFaq = config.knowledge.faqIds.length > 0;
    let knowledge: TurnKnowledge = { extraContext: [], tools: {}, hits: [], warning: null };
    // Sessões MCP só deste turno; fechadas no fim, com ou sem erro.
    const mcpPool = new McpSessionPool(opts.connectorFetch ? { fetch: opts.connectorFetch } : {});
    try {
      let embedder: Embedder | null = null;
      if (hasFaq) {
        try {
          embedder = await resolveEmbedder(workspaceId);
        } catch (err) {
          request.log.warn({ err }, "playground: embedder do FAQ indisponível");
        }
      }
      // A busca para se o cliente sair ("Parar") ou se o serviço de embeddings travar.
      knowledge = await prepareKnowledge(
        {
          db,
          workspaceId,
          embedder,
          log: request.log,
          signal: AbortSignal.any([disconnect.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
        },
        { config, incoming },
      );
      // Ferramentas dos conectores (segredos decifrados só lá dentro, nunca nos passos).
      const connectorTools = await buildConnectorTools(
        {
          db,
          workspaceId,
          masterKeys: keys,
          mcpPool,
          reservedNames: Object.keys(knowledge.tools),
          log: request.log,
          ...(opts.connectorFetch ? { fetch: opts.connectorFetch } : {}),
        },
        config.tools.connectorToolIds,
      );
      secrets.push(...connectorToolSecrets(connectorTools));
      const tools: Record<string, BotTool> = { ...knowledge.tools, ...connectorTools };
      result = await runTurn({
        config,
        attendantName: attendant.name,
        provider: principal.provider,
        fallbackProvider: fallback?.provider ?? null,
        history,
        incoming,
        extraContext: knowledge.extraContext,
        tools,
        contextTokenBudget: CONTEXT_TOKEN_BUDGET,
        signal: disconnect.signal,
      });
    } catch (err) {
      failure = redact(sanitizeError(err));
      request.log.error({ error: failure }, "playground turn failed");
    } finally {
      clearInterval(ping);
      await mcpPool.closeAll().catch((err) => {
        request.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "playground: falha ao fechar sessões MCP",
        );
      });
    }
    const durationMs = Math.round(performance.now() - started);

    const producerRow = result?.usedFallback && fallback ? fallback.row : principal.row;
    const producer = producerRow.kind;
    const billing = (SUBSCRIPTION_KINDS as readonly string[]).includes(producer)
      ? "subscription"
      : "api";
    const usedModel = result?.model ?? modelId;
    // P7-9: preço da lista de modelos em cache do provedor que respondeu; sem preço → null.
    let cost: number | null = null;
    if (result && billing === "api") {
      try {
        const cached = await scoped(db, workspaceId).providers.modelsCache.get(producerRow.id);
        const models = Array.isArray(cached?.models) ? (cached.models as ModelInfo[]) : [];
        cost = costUsd(result.usage, models.find((m) => m?.id === usedModel) ?? null, billing);
      } catch (err) {
        request.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "custo indisponível",
        );
      }
    }
    try {
      await scoped(db, workspaceId).runs.insert({
        attendantId: attendant.id,
        attendantVersionId: version.id,
        conversationId: null,
        providerKind: producer,
        billing,
        model: usedModel,
        inputTokens: result?.usage.inputTokens ?? 0,
        outputTokens: result?.usage.outputTokens ?? 0,
        costUsd: cost === null ? null : cost.toFixed(6),
        durationMs,
        status: result?.status ?? "error",
        error: result?.error != null ? redact(result.error) : failure,
        steps: result ? sanitizeSteps(result.steps, secrets) : null,
      });
    } catch (err) {
      request.log.error({ err }, "failed to record playground run");
    }

    // R5: assinatura que respondeu "não conectada" fica com status de erro na tela.
    for (const which of result?.notConnected ?? []) {
      const row = which === "primary" ? principal.row : fallback?.row;
      if (!row || !isSubscriptionKind(row.kind)) continue;
      try {
        await scoped(db, workspaceId).providers.update(row.id, {
          status: "error",
          lastError: NOT_CONNECTED[row.kind],
        });
      } catch (err) {
        request.log.error({ err }, "failed to mark subscription as not connected");
      }
      opts.subscriptions.invalidate(workspaceId, PARAM_OF[row.kind]);
    }

    if (result) {
      result.knowledge = knowledge.hits.map((h) => ({
        chunkId: h.chunkId,
        sourceTitle: h.sourceTitle,
        score: h.score,
      }));
      if (hasFaq) {
        send("knowledge", {
          hits: knowledge.hits.map((h) => ({
            sourceTitle: h.sourceTitle,
            title: h.title,
            page: h.page,
            score: h.score,
            preview: h.text.slice(0, PREVIEW_CHARS),
          })),
          warning: knowledge.warning,
        });
      }
      for (const step of result.steps) send("step", redactDeep(step, secrets));
      if (result.status === "error") send("error", { message: TURN_FAILED_MESSAGE });
      send("reply", { text: result.replyText, handoff: result.handoff, close: result.close });
      send("usage", {
        ...result.usage,
        model: result.model,
        usedFallback: result.usedFallback,
        billing,
        costUsd: cost,
      });
    } else {
      send("error", { message: INTERNAL_ERROR_MESSAGE });
    }
    send("done", {});
    reply.raw.off("close", onClose);
    reply.raw.end();
    // O hijack pula o onResponse: esta é a linha de conclusão da requisição.
    request.log.info(
      {
        attendantId: attendant.id,
        status: result?.status ?? "error",
        aborted: disconnect.signal.aborted,
        durationMs,
      },
      "playground turn finished",
    );
  });
}

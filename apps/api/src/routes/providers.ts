import {
  assertSafeBaseUrl,
  type createProvider,
  isProviderKindAllowed,
  type ModelInfo,
  type ModelProvider,
  redactSecret,
  UnsafeBaseUrlError,
} from "@botbot/agent";
import { decryptSecret, encryptSecret, last4, type MasterKeys } from "@botbot/core";
import {
  type aiProviders,
  type Db,
  PROVIDER_KINDS,
  SUBSCRIPTION_KINDS,
  type SubscriptionKind,
  scoped,
} from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Env } from "../env.ts";
import {
  effectiveStatus,
  PARAM_OF,
  type SubscriptionManager,
  type SubscriptionStatus,
} from "../services/subscription-login.ts";
import { IdParams, notFound } from "./common.ts";

type ProviderRow = typeof aiProviders.$inferSelect;

const MODELS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ERROR_CHARS = 500;

/** Só origem + caminho: http(s), sem usuário/senha, query ou fragmento. */
const HttpUrl = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .refine((raw) => !/[?#]/.test(raw), "sem query nem fragmento")
  // O Zod 4 roda as checagens mesmo depois de `z.url()` falhar: sem `canParse`, `new URL`
  // lançaria e viraria 500.
  .refine((raw) => {
    if (!URL.canParse(raw)) return false;
    const u = new URL(raw);
    return u.username === "" && u.password === "" && !raw.includes("@");
  }, "sem usuário/senha")
  .transform((u) => u.replace(/\/+$/, ""));
const Name = z.string().trim().min(1).max(100);
const Secret = z.string().trim().min(1).max(1000);

const CreateBody = z.object({
  kind: z.enum(PROVIDER_KINDS),
  name: Name,
  baseUrl: HttpUrl.nullish(),
  secret: Secret.nullish(),
});

const PatchBody = z.object({
  name: Name.optional(),
  baseUrl: HttpUrl.nullable().optional(),
  /** Omitido: mantém. `null`: remove. String: troca (recriptografa). */
  secret: Secret.nullable().optional(),
});

const ModelsQuery = z.object({ refresh: z.string().optional() });

/** Formato público: nunca `secretEnc` nem o segredo, só os 4 últimos caracteres. */
function toPublic(row: ProviderRow) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    baseUrl: row.baseUrl,
    secretPreview: row.secretLast4 ? `••••${row.secretLast4}` : null,
    status: row.status,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const invalid = (reply: FastifyReply, fields: string[]) =>
  reply.code(400).send({ error: "invalid_body", fields });
const fieldsOf = (err: z.ZodError) => err.issues.map((i) => i.path.join("."));

/**
 * Link-local e metadados de nuvem → false (o resto, inclusive rede privada e loopback, passa).
 * DNS que não resolve agora não bloqueia: a checagem se repete antes de cada envio da chave.
 */
async function baseUrlAllowed(url: string | null | undefined): Promise<boolean> {
  if (!url) return true;
  try {
    await assertSafeBaseUrl(url, { allowUnresolved: true });
    return true;
  } catch (err) {
    if (err instanceof UnsafeBaseUrlError) return false;
    throw err;
  }
}

const isSubscription = (kind: string): kind is SubscriptionKind =>
  (SUBSCRIPTION_KINDS as readonly string[]).includes(kind);

/**
 * Assinatura na lista: o `status` vem do CLI oficial (`auth status`, em cache por 60 s) e vira
 * `ok` | `nao_conectado` | `erro`. Logada, mas com o último uso marcado como erro no banco (ex.:
 * turno com a conta desconectada, R5) → `erro`, com o `lastError` do banco.
 */
function withSubscription(row: ProviderRow, sub: SubscriptionStatus) {
  return {
    ...toPublic(row),
    status: effectiveStatus(sub, row.status),
    account: sub.account,
    cliVersion: sub.cliVersion,
    riskAcknowledgedAt: row.riskAcknowledgedAt,
  };
}

/** Assinatura não tem chave nem URL: quem manda um dos dois está errado. */
const fieldNotAllowed = (reply: FastifyReply, fields: string[]) =>
  reply.code(400).send({ error: "campo_nao_permitido", fields });

/** Violação do índice único parcial (um provedor de cada assinatura por workspace). */
function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
}

const baseUrlNotAllowed = (reply: FastifyReply) =>
  reply.code(400).send({ error: "base_url_not_allowed" });

export async function providerRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    keys: MasterKeys;
    env: Env;
    subscriptions: SubscriptionManager;
    createProvider: typeof createProvider;
  },
) {
  const { db, keys, env, subscriptions } = opts;
  const nodeEnv = env.NODE_ENV;

  /** Cria o provedor do agente com o segredo descriptografado (só em memória). */
  function build(row: ProviderRow): { provider: ModelProvider; secret: string | null } {
    const secret = row.secretEnc ? decryptSecret(row.secretEnc, keys) : null;
    const provider = opts.createProvider(
      { id: row.id, workspaceId: row.workspaceId, kind: row.kind, baseUrl: row.baseUrl, secret },
      {
        nodeEnv,
        dataDir: env.BOTBOT_DATA_DIR,
        ...(env.CLAUDE_BIN ? { claudeBin: env.CLAUDE_BIN } : {}),
        ...(env.CODEX_BIN ? { codexBin: env.CODEX_BIN } : {}),
      },
    );
    return { provider, secret };
  }

  /** Mensagem de erro segura para resposta e banco (sem segredo, tamanho limitado). */
  function safeMessage(err: unknown, secret: string | null): string {
    const msg = err instanceof Error ? err.message : String(err);
    return redactSecret(msg, secret).slice(0, MAX_ERROR_CHARS);
  }

  app.get("/api/providers", async (request) => {
    const { workspaceId } = request.ctx;
    const rows = await scoped(db, workspaceId).providers.list();
    return Promise.all(
      rows.map(async (row) =>
        isSubscription(row.kind)
          ? withSubscription(row, await subscriptions.status(workspaceId, PARAM_OF[row.kind]))
          : toPublic(row),
      ),
    );
  });

  app.post("/api/providers", async (request, reply) => {
    const parsed = CreateBody.safeParse(request.body);
    if (!parsed.success) return invalid(reply, fieldsOf(parsed.error));
    const { kind, name, baseUrl, secret } = parsed.data;
    if (!isProviderKindAllowed(kind, nodeEnv)) {
      return reply.code(400).send({ error: "provider_not_allowed" });
    }
    if (isSubscription(kind)) {
      const sent = [baseUrl != null ? "baseUrl" : null, secret != null ? "secret" : null];
      const fields = sent.filter((f): f is string => f !== null);
      if (fields.length) return fieldNotAllowed(reply, fields);
    }
    if (kind === "openai_compatible" && !baseUrl) return invalid(reply, ["baseUrl"]);
    if (!(await baseUrlAllowed(baseUrl))) return baseUrlNotAllowed(reply);
    try {
      const row = await scoped(db, request.ctx.workspaceId).providers.insert({
        kind,
        name,
        baseUrl: baseUrl ?? null,
        secretEnc: secret ? encryptSecret(secret, keys) : null,
        secretLast4: secret ? last4(secret) : null,
      });
      return reply.code(201).send(toPublic(row));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return reply.code(409).send({
        error: "assinatura_ja_existe",
        message: "Este workspace já tem um provedor desse tipo de assinatura.",
      });
    }
  });

  app.get("/api/providers/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const row = await scoped(db, request.ctx.workspaceId).providers.get(params.data.id);
    return row ? toPublic(row) : notFound(reply);
  });

  app.patch("/api/providers/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const providers = scoped(db, request.ctx.workspaceId).providers;
    const current = await providers.get(params.data.id);
    if (!current) return notFound(reply);
    const parsed = PatchBody.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, fieldsOf(parsed.error));
    const { name, baseUrl, secret } = parsed.data;
    if (isSubscription(current.kind)) {
      const sent = [
        baseUrl !== undefined ? "baseUrl" : null,
        secret !== undefined ? "secret" : null,
      ];
      const fields = sent.filter((f): f is string => f !== null);
      if (fields.length) return fieldNotAllowed(reply, fields);
    }

    const nextBaseUrl = baseUrl === undefined ? current.baseUrl : baseUrl;
    if (current.kind === "openai_compatible" && !nextBaseUrl) return invalid(reply, ["baseUrl"]);
    const baseUrlChanged = nextBaseUrl !== current.baseUrl;
    // Sem isto, quem sequestrasse a sessão apontaria o baseUrl para outro host e o próximo
    // /test ou /models mandaria a chave guardada para lá. `secret: null` também conta
    // (remove a chave explicitamente).
    if (baseUrlChanged && secret === undefined) {
      return reply.code(400).send({ error: "secret_required_on_baseurl_change" });
    }
    if (baseUrlChanged && !(await baseUrlAllowed(nextBaseUrl))) return baseUrlNotAllowed(reply);

    const patch: Parameters<typeof providers.update>[1] = {};
    if (name !== undefined) patch.name = name;
    if (baseUrlChanged) patch.baseUrl = nextBaseUrl;
    if (secret !== undefined) {
      patch.secretEnc = secret ? encryptSecret(secret, keys) : null;
      patch.secretLast4 = secret ? last4(secret) : null;
    }
    // Mudou para onde/como conecta: o último teste e a lista de modelos não valem mais.
    const connectionChanged = baseUrlChanged || secret !== undefined;
    if (connectionChanged) {
      patch.status = "unknown";
      patch.lastError = null;
    }
    const row = await providers.update(current.id, patch);
    if (!row) return notFound(reply);
    if (connectionChanged) await providers.modelsCache.remove(row.id);
    return toPublic(row);
  });

  app.delete("/api/providers/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = scoped(db, request.ctx.workspaceId);
    // O FAQ depende do provedor de embeddings: apagar quebraria a indexação e a busca em silêncio.
    if ((await s.workspace.get())?.embeddingProviderId === params.data.id) {
      return reply.code(409).send({
        error: "provider_em_uso",
        message:
          "Este provedor é usado nos embeddings do FAQ. Troque o provedor em Configurações > Embeddings antes de apagá-lo.",
      });
    }
    const current = await s.providers.get(params.data.id);
    if (!current) return notFound(reply);
    // Assinatura: desconecta antes de apagar (logout oficial, login em andamento encerrado e
    // pasta de credenciais apagada), como no DELETE /api/subscriptions/:kind.
    if (isSubscription(current.kind)) {
      await subscriptions.logout(request.ctx.workspaceId, PARAM_OF[current.kind]);
    }
    const row = await s.providers.remove(current.id);
    return row ? reply.code(204).send() : notFound(reply);
  });

  app.post("/api/providers/:id/test", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const providers = scoped(db, request.ctx.workspaceId).providers;
    const row = await providers.get(params.data.id);
    if (!row) return notFound(reply);

    let result: { ok: true } | { ok: false; error: string };
    let secret: string | null = null;
    try {
      const built = build(row);
      secret = built.secret;
      result = await built.provider.testConnection();
    } catch (err) {
      result = { ok: false, error: safeMessage(err, secret) };
    }
    const error = result.ok ? null : safeMessage(new Error(result.error), secret);
    const updated = await providers.update(row.id, {
      status: result.ok ? "ok" : "error",
      lastError: error,
    });
    // O teste é uma checagem explícita: o próximo status da assinatura vem do CLI, não do cache.
    if (isSubscription(row.kind)) {
      subscriptions.invalidate(request.ctx.workspaceId, PARAM_OF[row.kind]);
    }
    if (!updated) return notFound(reply);
    return result.ok
      ? { ok: true, provider: toPublic(updated) }
      : { ok: false, error, provider: toPublic(updated) };
  });

  app.get("/api/providers/:id/models", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const query = ModelsQuery.safeParse(request.query);
    const refresh = query.success && (query.data.refresh === "1" || query.data.refresh === "true");
    const providers = scoped(db, request.ctx.workspaceId).providers;
    const row = await providers.get(params.data.id);
    if (!row) return notFound(reply);

    if (!refresh) {
      const cached = await providers.modelsCache.get(row.id);
      if (cached && Date.now() - cached.fetchedAt.getTime() < MODELS_TTL_MS) {
        return { models: cached.models as ModelInfo[], fetchedAt: cached.fetchedAt, cached: true };
      }
    }

    let secret: string | null = null;
    let models: ModelInfo[];
    try {
      const built = build(row);
      secret = built.secret;
      models = await built.provider.listModels();
    } catch (err) {
      return reply.code(502).send({ error: "provider_error", message: safeMessage(err, secret) });
    }
    const saved = await providers.modelsCache.put(row.id, models);
    return { models, fetchedAt: saved.fetchedAt, cached: false };
  });
}

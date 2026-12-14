import {
  createProvider,
  isProviderKindAllowed,
  type ModelInfo,
  type ModelProvider,
  redactSecret,
} from "@botbot/agent";
import { decryptSecret, encryptSecret, last4, type MasterKeys } from "@botbot/core";
import { type aiProviders, type Db, PROVIDER_KINDS, scoped } from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Env } from "../env.ts";

type ProviderRow = typeof aiProviders.$inferSelect;

const MODELS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ERROR_CHARS = 500;

const HttpUrl = z
  .url({ protocol: /^https?$/ })
  .max(2000)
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IdParams = z.object({ id: z.string().regex(UUID) });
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

const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found" });

export async function providerRoutes(
  app: FastifyInstance,
  opts: { db: Db; keys: MasterKeys; env: Env },
) {
  const { db, keys, env } = opts;
  const nodeEnv = env.NODE_ENV;

  /** Cria o provedor do agente com o segredo descriptografado (só em memória). */
  function build(row: ProviderRow): { provider: ModelProvider; secret: string | null } {
    const secret = row.secretEnc ? decryptSecret(row.secretEnc, keys) : null;
    const provider = createProvider(
      { id: row.id, kind: row.kind, baseUrl: row.baseUrl, secret },
      { nodeEnv },
    );
    return { provider, secret };
  }

  /** Mensagem de erro segura para resposta e banco (sem segredo, tamanho limitado). */
  function safeMessage(err: unknown, secret: string | null): string {
    const msg = err instanceof Error ? err.message : String(err);
    return redactSecret(msg, secret).slice(0, MAX_ERROR_CHARS);
  }

  app.get("/api/providers", async (request) => {
    const rows = await scoped(db, request.ctx.workspaceId).providers.list();
    return rows.map(toPublic);
  });

  app.post("/api/providers", async (request, reply) => {
    const parsed = CreateBody.safeParse(request.body);
    if (!parsed.success) return invalid(reply, fieldsOf(parsed.error));
    const { kind, name, baseUrl, secret } = parsed.data;
    if (!isProviderKindAllowed(kind, nodeEnv)) {
      return reply.code(400).send({ error: "provider_not_allowed" });
    }
    if (kind === "openai_compatible" && !baseUrl) return invalid(reply, ["baseUrl"]);
    const row = await scoped(db, request.ctx.workspaceId).providers.insert({
      kind,
      name,
      baseUrl: baseUrl ?? null,
      secretEnc: secret ? encryptSecret(secret, keys) : null,
      secretLast4: secret ? last4(secret) : null,
    });
    return reply.code(201).send(toPublic(row));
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

    const nextBaseUrl = baseUrl === undefined ? current.baseUrl : baseUrl;
    if (current.kind === "openai_compatible" && !nextBaseUrl) return invalid(reply, ["baseUrl"]);

    const patch: Parameters<typeof providers.update>[1] = {};
    if (name !== undefined) patch.name = name;
    if (baseUrl !== undefined) patch.baseUrl = baseUrl;
    if (secret !== undefined) {
      patch.secretEnc = secret ? encryptSecret(secret, keys) : null;
      patch.secretLast4 = secret ? last4(secret) : null;
    }
    // Mudou para onde/como conecta: o último teste não vale mais.
    if (baseUrl !== undefined || secret !== undefined) {
      patch.status = "unknown";
      patch.lastError = null;
    }
    const row = await providers.update(current.id, patch);
    return row ? toPublic(row) : notFound(reply);
  });

  app.delete("/api/providers/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const row = await scoped(db, request.ctx.workspaceId).providers.remove(params.data.id);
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

import { type Db, scoped } from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  effectiveStatus,
  LoginStartError,
  PROVIDER_KIND_OF,
  PUBLIC_STATUS_OF,
  SUBSCRIPTION_PARAMS,
  type SubscriptionManager,
  type SubscriptionParam,
} from "../services/subscription-login.ts";
import { invalidBody, issuesOf, notFound, UUID } from "./common.ts";

const KindParams = z.object({ kind: z.enum(SUBSCRIPTION_PARAMS) });
const LoginParams = KindParams.extend({ loginId: z.string().regex(UUID) });
/** Código colado da página de login: uma linha só (vai para o stdin do CLI). */
const CodeBody = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: recusa quebras de linha e controles.
    .refine((c) => !/[\u0000-\u001f\u007f]/.test(c), "uma linha, sem caracteres de controle"),
});

const NAME_OF: Record<SubscriptionParam, string> = {
  claude: "Conta do Claude",
  chatgpt: "Conta do ChatGPT",
};

/** Violação do índice único parcial (um provedor de cada assinatura por workspace). */
function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
}

const loginUnavailable = (reply: FastifyReply) =>
  reply.code(502).send({
    error: "login_indisponivel",
    message: "Não foi possível iniciar o login. Tente de novo.",
  });

/**
 * Login, status e desconexão das assinaturas (`kind` = `claude` | `chatgpt`).
 * Tudo no workspace da sessão; nada da saída dos CLIs chega à resposta ou ao log.
 */
export async function subscriptionRoutes(
  app: FastifyInstance,
  opts: { db: Db; subscriptions: SubscriptionManager },
) {
  const { db, subscriptions } = opts;

  const providerOf = async (workspaceId: string, kind: SubscriptionParam) => {
    const rows = await scoped(db, workspaceId).providers.list();
    return rows.find((r) => r.kind === PROVIDER_KIND_OF[kind]) ?? null;
  };

  app.post("/api/subscriptions/:kind/risk-ack", async (request, reply) => {
    const params = KindParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind } = params.data;
    const { workspaceId } = request.ctx;
    const providers = scoped(db, workspaceId).providers;
    let row = await providerOf(workspaceId, kind);
    if (!row) {
      try {
        row = await providers.insert({
          kind: PROVIDER_KIND_OF[kind],
          name: NAME_OF[kind],
          riskAcknowledgedAt: new Date(),
        });
      } catch (err) {
        // Dois cliques ao mesmo tempo: o outro já criou.
        if (!isUniqueViolation(err)) throw err;
        row = await providerOf(workspaceId, kind);
      }
    }
    if (!row) return notFound(reply);
    if (!row.riskAcknowledgedAt) {
      row = (await providers.update(row.id, { riskAcknowledgedAt: new Date() })) ?? row;
    }
    return { providerId: row.id, riskAcknowledgedAt: row.riskAcknowledgedAt };
  });

  app.post("/api/subscriptions/:kind/login", async (request, reply) => {
    const params = KindParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind } = params.data;
    const { workspaceId } = request.ctx;
    const row = await providerOf(workspaceId, kind);
    if (!row?.riskAcknowledgedAt) {
      return reply.code(409).send({ error: "aviso_de_risco_pendente" });
    }
    try {
      return await subscriptions.start(workspaceId, kind, {
        onDone: async (state) => {
          if (state !== "conectado") return;
          const current = await providerOf(workspaceId, kind);
          if (current) {
            await scoped(db, workspaceId).providers.update(current.id, {
              status: "ok",
              lastError: null,
            });
          }
        },
      });
    } catch (err) {
      if (err instanceof LoginStartError) return loginUnavailable(reply);
      throw err;
    }
  });

  app.post("/api/subscriptions/:kind/login/:loginId/code", async (request, reply) => {
    const params = LoginParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind, loginId } = params.data;
    const body = CodeBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const result = subscriptions.submitCode(request.ctx.workspaceId, kind, loginId, body.data.code);
    if (result === "not_found") return notFound(reply);
    if (result === "closed") return reply.code(409).send({ error: "login_encerrado" });
    return reply.code(204).send();
  });

  app.get("/api/subscriptions/:kind/login/:loginId", async (request, reply) => {
    const params = LoginParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind, loginId } = params.data;
    const login = subscriptions.get(request.ctx.workspaceId, kind, loginId);
    return login ?? notFound(reply);
  });

  /**
   * Status da assinatura no workspace, com ou sem provedor no banco (antes do aviso de risco ou
   * depois de desconectar). Mesma regra do `GET /api/providers`, com o cache de 60 s.
   */
  app.get("/api/subscriptions/:kind", async (request, reply) => {
    const params = KindParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind } = params.data;
    const { workspaceId } = request.ctx;
    const [row, sub] = await Promise.all([
      providerOf(workspaceId, kind),
      subscriptions.status(workspaceId, kind),
    ]);
    const status = PUBLIC_STATUS_OF[effectiveStatus(sub, row?.status ?? null)];
    return {
      kind,
      providerId: row?.id ?? null,
      status,
      account: kind === "chatgpt" ? null : sub.account,
      cliVersion: sub.cliVersion,
      riskAcknowledgedAt: row?.riskAcknowledgedAt ?? null,
      lastError: row?.lastError ?? null,
    };
  });

  /** Cancela o login em andamento (processo morto, pasta temporária apagada); credenciais intactas. */
  app.delete("/api/subscriptions/:kind/login/:loginId", async (request, reply) => {
    const params = LoginParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind, loginId } = params.data;
    const cancelled = await subscriptions.cancel(request.ctx.workspaceId, kind, loginId);
    return cancelled ? reply.code(204).send() : notFound(reply);
  });

  app.delete("/api/subscriptions/:kind", async (request, reply) => {
    const params = KindParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { kind } = params.data;
    const { workspaceId } = request.ctx;
    await subscriptions.logout(workspaceId, kind);
    // Atendentes que usavam o provedor ficam com "Provedor removido" (como no Plano 1).
    const row = await providerOf(workspaceId, kind);
    if (row) await scoped(db, workspaceId).providers.remove(row.id);
    return reply.code(204).send();
  });
}

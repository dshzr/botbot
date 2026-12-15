import type { Db } from "@botbot/db";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { AUTH_BASE_PATH, type Auth } from "../auth.ts";
import {
  findMembershipOf,
  findUserProfile,
  type Identity,
  type Role,
} from "../services/bootstrap.ts";
import { INTERNAL_GRANT_HEADER, type InternalGrants } from "../services/internal-grants.ts";

export type RequestCtx = { userId: string; workspaceId: string; role: Role };

declare module "fastify" {
  interface FastifyRequest {
    /** Preenchido em toda rota que não seja pública (a requisição não chega sem ele). */
    ctx: RequestCtx;
    identity: Identity;
  }
  interface FastifyContextConfig {
    /** Rota sem sessão (`/api/setup`, `/api/auth/*`). */
    public?: boolean;
    /** Rota que aceita `multipart/form-data` no lugar de JSON (só o upload de fontes). */
    allowMultipart?: boolean;
    /**
     * Rota do visitante (`/api/public/chat/*`): a checagem de `Origin` é a da caixa (feita na
     * própria rota), não a do painel. A exigência de JSON continua valendo.
     */
    publicCors?: boolean;
  }
}

/**
 * Nega por padrão: toda requisição exige sessão do Better Auth, a não ser que a rota
 * encontrada pelo roteador tenha `config.public`. A decisão usa a rota já casada (não a URL
 * crua, que pode vir com `%XX`). Requisição sem rota também exige sessão: sem cookie a
 * resposta é 401, sem revelar quais rotas existem; com sessão segue para o 404.
 */
const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** A requisição traz corpo (mesmo vazio declarado não conta). */
function hasBody(request: FastifyRequest): boolean {
  const length = request.headers["content-length"];
  if (length !== undefined) return Number(length) > 0;
  return request.headers["transfer-encoding"] !== undefined;
}

function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

function isMultipart(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "multipart/form-data";
}

export const sessionPlugin = fp<{
  auth: Auth;
  db: Db;
  webUrl: string;
  /** Passes internos (`app.inject` das ferramentas do catálogo); ver `internal-grants.ts`. */
  grants?: InternalGrants;
}>(async (app, opts) => {
  const { auth, db } = opts;
  const webOrigin = new URL(opts.webUrl).origin;
  app.decorateRequest("ctx", null as unknown as RequestCtx);
  app.decorateRequest("identity", null as unknown as Identity);

  /**
   * CSRF (spec §11), além do cookie SameSite=Lax: em métodos que mudam estado, `Origin`
   * presente e diferente do painel → 403; corpo que não seja JSON → 415 (bloqueia os
   * "simple requests" entre sites: text/plain e formulários). `/api/auth/*` fica de fora: o
   * Better Auth confere a origem com `trustedOrigins`. Upload multipart só passa na rota
   * que declara `config.allowMultipart`; o `Origin` continua valendo para ela.
   */
  app.addHook("onRequest", async (request, reply) => {
    if (!STATE_CHANGING.has(request.method)) return;
    const route = request.routeOptions.url;
    if (route === AUTH_BASE_PATH || route?.startsWith(`${AUTH_BASE_PATH}/`)) return;
    const origin = request.headers.origin;
    const ownOriginCheck = request.routeOptions.config?.publicCors === true;
    if (!ownOriginCheck && origin !== undefined && origin !== webOrigin) {
      return reply.code(403).send({ error: "bad_origin" });
    }
    const contentType = request.headers["content-type"];
    const multipartOk =
      request.routeOptions.config?.allowMultipart === true && isMultipart(contentType);
    if (hasBody(request) && !isJson(contentType) && !multipartOk) {
      return reply.code(415).send({ error: "unsupported_media_type" });
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    if (reply.sent) return;
    if (request.routeOptions.config?.public === true) return;
    // Preflight do CORS: o @fastify/cors responde antes; aqui só por garantia.
    if (request.method === "OPTIONS" && request.headers["access-control-request-method"]) return;

    // Pedido interno com passe (só `app.inject` do próprio processo conhece o valor): mesma
    // identidade da credencial, conferindo que o usuário segue no MESMO workspace.
    const grantKey = request.headers[INTERNAL_GRANT_HEADER];
    if (grantKey !== undefined) {
      const grant = typeof grantKey === "string" ? opts.grants?.get(grantKey) : null;
      if (!grant) return reply.code(401).send({ error: "unauthorized" });
      const [member, profile] = await Promise.all([
        findMembershipOf(db, grant.userId),
        findUserProfile(db, grant.userId),
      ]);
      if (!member || !profile || member.workspace.id !== grant.workspaceId) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      request.ctx = { userId: grant.userId, workspaceId: member.workspace.id, role: member.role };
      request.identity = { user: profile, workspace: member.workspace };
      return;
    }

    // `returnHeaders`: quando a sessão passa de `updateAge` (1 dia), o Better Auth estende o
    // vencimento e devolve o cookie novo — sem repassá-lo, o dono cairia a cada 7 dias.
    let found: Awaited<ReturnType<typeof auth.api.getSession>>;
    try {
      const result = await auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
        returnHeaders: true,
      });
      found = result.response;
      const cookies = result.headers?.getSetCookie() ?? [];
      if (cookies.length > 0) reply.header("set-cookie", cookies);
    } catch {
      // Ex.: sessão apagada no meio da renovação.
      found = null;
    }
    if (!found) return reply.code(401).send({ error: "unauthorized" });
    const membership = await findMembershipOf(db, found.user.id);
    if (!membership) return reply.code(401).send({ error: "unauthorized" });
    const { workspace, role } = membership;

    request.ctx = { userId: found.user.id, workspaceId: workspace.id, role };
    request.identity = {
      user: { id: found.user.id, name: found.user.name, email: found.user.email },
      workspace,
    };
  });

  // Segunda trava: nenhum handler não público roda sem `ctx`.
  app.addHook("preHandler", async (request, reply) => {
    if (request.routeOptions.config?.public === true) return;
    if (request.method === "OPTIONS" && request.headers["access-control-request-method"]) return;
    if (!request.ctx) return reply.code(401).send({ error: "unauthorized" });
  });
});

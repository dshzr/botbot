import type { Db } from "@botbot/db";
import { fromNodeHeaders } from "better-auth/node";
import fp from "fastify-plugin";
import type { Auth } from "../auth.ts";
import { findMembershipOf, type Identity, type Role } from "../services/bootstrap.ts";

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
  }
}

/**
 * Nega por padrão: toda requisição exige sessão do Better Auth, a não ser que a rota
 * encontrada pelo roteador tenha `config.public`. A decisão usa a rota já casada (não a URL
 * crua, que pode vir com `%XX`). Requisição sem rota também exige sessão: sem cookie a
 * resposta é 401, sem revelar quais rotas existem; com sessão segue para o 404.
 */
export const sessionPlugin = fp<{ auth: Auth; db: Db }>(async (app, { auth, db }) => {
  app.decorateRequest("ctx", null as unknown as RequestCtx);
  app.decorateRequest("identity", null as unknown as Identity);

  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.config?.public === true) return;
    // Preflight do CORS: o @fastify/cors responde antes; aqui só por garantia.
    if (request.method === "OPTIONS" && request.headers["access-control-request-method"]) return;

    const found = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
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

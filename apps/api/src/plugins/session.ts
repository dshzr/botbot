import type { Db } from "@botbot/db";
import { fromNodeHeaders } from "better-auth/node";
import fp from "fastify-plugin";
import type { Auth } from "../auth.ts";
import { findWorkspaceOf, type Identity } from "../services/bootstrap.ts";

export type RequestCtx = { userId: string; workspaceId: string };

declare module "fastify" {
  interface FastifyRequest {
    /** Preenchido em toda rota `/api/*` que não seja pública. */
    ctx: RequestCtx;
    identity: Identity;
  }
  interface FastifyContextConfig {
    /** Rota sem sessão (`/api/setup`, `/api/auth/*`). */
    public?: boolean;
  }
}

/**
 * Exige sessão do Better Auth em toda rota `/api/*` sem `config.public`, inclusive em rotas
 * inexistentes (401 antes do 404, para não revelar o que existe). Sem sessão → 401.
 */
export const sessionPlugin = fp<{ auth: Auth; db: Db }>(async (app, { auth, db }) => {
  app.decorateRequest("ctx", null as unknown as RequestCtx);
  app.decorateRequest("identity", null as unknown as Identity);

  app.addHook("onRequest", async (request, reply) => {
    if (request.method === "OPTIONS") return;
    if (!request.url.startsWith("/api/")) return;
    if (request.routeOptions.config?.public === true) return;

    const found = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!found) return reply.code(401).send({ error: "unauthorized" });
    const workspace = await findWorkspaceOf(db, found.user.id);
    if (!workspace) return reply.code(401).send({ error: "unauthorized" });

    request.ctx = { userId: found.user.id, workspaceId: workspace.id };
    request.identity = {
      user: { id: found.user.id, name: found.user.name, email: found.user.email },
      workspace,
    };
  });
});

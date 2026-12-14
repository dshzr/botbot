import type { Writable } from "node:stream";
import type { MasterKeys } from "@botbot/core";
import type { Db } from "@botbot/db";
import type { Embedder } from "@botbot/knowledge";
import cors from "@fastify/cors";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import { createAuth } from "./auth.ts";
import type { Env } from "./env.ts";
import { createLogger } from "./logger.ts";
import { sessionPlugin } from "./plugins/session.ts";
import { attendantRoutes } from "./routes/attendants.ts";
import { authRoutes } from "./routes/auth.ts";
import { meRoutes } from "./routes/me.ts";
import { playgroundRoutes } from "./routes/playground.ts";
import { providerRoutes } from "./routes/providers.ts";
import { setupRoutes } from "./routes/setup.ts";
import { workspaceRoutes } from "./routes/workspace.ts";

export type ServerDeps = {
  db: Db;
  keys: MasterKeys;
  env: Env;
  /** Destino dos logs (padrão: stdout). Usado nos testes para inspecionar a saída. */
  logStream?: Writable;
  /** Intervalo do `: ping` da janela de teste (padrão 15 s; menor nos testes). */
  playgroundPingMs?: number;
  /** Troca o resolvedor de embeddings do workspace (testes). */
  embedderFor?: (workspaceId: string) => Promise<Embedder>;
};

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
  app.register(sessionPlugin, { auth, db, webUrl: env.WEB_URL });
  app.register(authRoutes, { auth, env });
  app.register(setupRoutes, { db, auth, env });
  app.register(meRoutes);
  app.register(workspaceRoutes, { db });
  app.register(providerRoutes, { db, keys: deps.keys, env });
  app.register(attendantRoutes, { db });
  app.register(playgroundRoutes, {
    db,
    keys: deps.keys,
    env,
    ...(deps.embedderFor ? { embedderFor: deps.embedderFor } : {}),
    ...(deps.playgroundPingMs !== undefined ? { pingIntervalMs: deps.playgroundPingMs } : {}),
  });

  return app;
}

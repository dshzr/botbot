import type { Writable } from "node:stream";
import type { MasterKeys } from "@botbot/core";
import type { Db } from "@botbot/db";
import cors from "@fastify/cors";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { createAuth } from "./auth.ts";
import type { Env } from "./env.ts";
import { createLogger } from "./logger.ts";
import { sessionPlugin } from "./plugins/session.ts";
import { authRoutes } from "./routes/auth.ts";
import { meRoutes } from "./routes/me.ts";
import { setupRoutes } from "./routes/setup.ts";

export type ServerDeps = {
  db: Db;
  keys: MasterKeys;
  env: Env;
  /** Destino dos logs (padrão: stdout). Usado nos testes para inspecionar a saída. */
  logStream?: Writable;
};

/** Monta o servidor sem ler `process.env`: tudo chega por `deps`. */
export function buildServer(deps: ServerDeps): FastifyInstance {
  const { db, env } = deps;
  const logger: FastifyBaseLogger = createLogger(env, deps.logStream);
  const app = Fastify({ loggerInstance: logger });
  const auth = createAuth({ db, env, log: app.log });

  app.register(cors, {
    origin: [env.WEB_URL],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  app.register(sessionPlugin, { auth, db });
  app.register(authRoutes, { auth, env });
  app.register(setupRoutes, { db, auth });
  app.register(meRoutes);

  return app;
}

import { account, type Db, newId, session, user, verification } from "@botbot/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { FastifyBaseLogger } from "fastify";
import type { Env } from "./env.ts";

export const AUTH_BASE_PATH = "/api/auth";

/**
 * Better Auth com e-mail e senha. O cadastro público fica desligado: o único usuário (dono)
 * nasce em `POST /api/setup` (services/bootstrap.ts).
 */
export function createAuth(deps: { db: Db; env: Env; log: FastifyBaseLogger }) {
  const { db, env, log } = deps;
  return betterAuth({
    appName: "Botbot",
    baseURL: env.API_URL,
    basePath: AUTH_BASE_PATH,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification },
    }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
    trustedOrigins: [env.WEB_URL],
    telemetry: { enabled: false },
    // Ligado em todos os ambientes; o IP vem de `x-forwarded-for`, que routes/auth.ts sempre
    // reescreve com `request.ip` (o valor do cliente é descartado).
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customRules: { "/sign-in/email": { window: 60, max: env.LOGIN_RATE_LIMIT } },
    },
    advanced: {
      useSecureCookies: env.NODE_ENV === "production",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      database: { generateId: () => newId() },
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    logger: {
      // Só a mensagem e erros: os argumentos extras podem trazer dados do usuário.
      log: (level, message, ...args) => {
        const err = args.find((a) => a instanceof Error);
        log[level](err ? { err } : {}, `better-auth: ${message}`);
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

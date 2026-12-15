import type { FastifyBaseLogger } from "fastify";
import { type DestinationStream, pino } from "pino";
import type { Env } from "./env.ts";

/** Caminhos redigidos nos logs (Global Constraints + os headers de request/resposta). */
export const REDACT_PATHS = [
  "*.apiKey",
  "*.secret",
  "*.authorization",
  "*.cookie",
  "*.password",
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-setup-token']",
  "req.headers['x-botbot-internal']",
  'res.headers["set-cookie"]',
];

type ErrLike = {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  code?: unknown;
  statusCode?: unknown;
  cause?: unknown;
};

/** Erro de consulta do drizzle: a mensagem e a stack trazem o SQL e os parâmetros. */
function isQueryError(err: ErrLike): boolean {
  return "query" in err || "params" in err;
}

/**
 * Serializa erros sem SQL nem parâmetros. Erros de consulta viram "database query failed"
 * (sem stack, que repete a mensagem); a causa do driver entra só com nome, código e mensagem.
 */
export function safeErr(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return { message: String(value) };
  const err = value as ErrLike;
  const query = isQueryError(err);
  const cause = err.cause && typeof err.cause === "object" ? (err.cause as ErrLike) : undefined;
  return {
    type: typeof err.name === "string" ? err.name : "Error",
    message: query ? "database query failed" : String(err.message ?? ""),
    code: err.code ?? cause?.code,
    statusCode: err.statusCode,
    stack: query ? undefined : err.stack,
    cause:
      cause && !isQueryError(cause)
        ? { type: cause.name, code: cause.code, message: String(cause.message ?? "") }
        : undefined,
  };
}

export function createLogger(
  env: Pick<Env, "LOG_LEVEL">,
  stream?: DestinationStream,
): FastifyBaseLogger {
  const options = {
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: "[Redacted]" },
    serializers: {
      err: safeErr,
      error: safeErr,
      req: (req: { method: string; url: string; headers: Record<string, unknown> }) => ({
        method: req.method,
        url: req.url,
        headers: req.headers,
      }),
    },
  };
  return stream ? pino(options, stream) : pino(options);
}

import { type DestinationStream, type Logger, pino } from "pino";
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
  'res.headers["set-cookie"]',
];

export function createLogger(env: Pick<Env, "LOG_LEVEL">, stream?: DestinationStream): Logger {
  const options = {
    level: env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: "[Redacted]" },
    serializers: {
      req: (req: { method: string; url: string; headers: Record<string, unknown> }) => ({
        method: req.method,
        url: req.url,
        headers: req.headers,
      }),
    },
  };
  return stream ? pino(options, stream) : pino(options);
}

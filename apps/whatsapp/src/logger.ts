import { type Logger, pino } from "pino";
import type { Env } from "./env.ts";

export function createLogger(env: Pick<Env, "LOG_LEVEL">): Logger {
  return pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: ["*.apiKey", "*.secret", "*.authorization", "*.password", "*.qr", "*.code", "*.creds"],
      censor: "[Redacted]",
    },
  });
}

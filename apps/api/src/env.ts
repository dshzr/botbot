import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  DATABASE_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET: use ao menos 32 caracteres"),
  BOTBOT_MASTER_KEY: z.string().min(1, "BOTBOT_MASTER_KEY ausente"),
  API_URL: z.url(),
  WEB_URL: z.url(),
});

export type Env = z.infer<typeof EnvSchema>;

/** Valida as variáveis de ambiente; lança com a lista do que falta ou está errado. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Ambiente inválido:\n- ${issues.join("\n- ")}`);
  }
  return parsed.data;
}

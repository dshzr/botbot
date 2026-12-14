import { z } from "zod";

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DATABASE_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET: use ao menos 32 caracteres"),
    BOTBOT_MASTER_KEY: z.string().min(1, "BOTBOT_MASTER_KEY ausente"),
    API_URL: z.url(),
    WEB_URL: z.url(),
    /** Exigido no `POST /api/setup` (header `x-setup-token`). Obrigatório em produção. */
    SETUP_TOKEN: z.string().min(16, "SETUP_TOKEN: use ao menos 16 caracteres").optional(),
    /**
     * `trustProxy` do Fastify: vazio/false = desligado (padrão), `true`, número de saltos ou
     * lista de IPs/CIDRs separados por vírgula. Só ligar atrás de um proxy que reescreve o XFF.
     */
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((v): boolean | number | string[] => {
        const s = v?.trim() ?? "";
        if (s === "" || s === "false") return false;
        if (s === "true") return true;
        if (/^\d+$/.test(s)) return Number(s);
        return s
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
      }),
    /** Tentativas de login por IP por minuto. */
    LOGIN_RATE_LIMIT: z.coerce.number().int().positive().default(5),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.SETUP_TOKEN) {
      ctx.addIssue({
        code: "custom",
        path: ["SETUP_TOKEN"],
        message: "obrigatório em produção",
      });
    }
  });

export type Env = z.output<typeof EnvSchema>;

/** Valida as variáveis de ambiente; lança com a lista do que falta ou está errado. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // Variável vazia (`SETUP_TOKEN=` no .env) conta como ausente.
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Ambiente inválido:\n- ${issues.join("\n- ")}`);
  }
  return parsed.data;
}

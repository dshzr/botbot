import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VALKEY_PREFIX_RE } from "@botbot/queue";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DATABASE_URL: z.url(),
    VALKEY_URL: z.string().min(1, "VALKEY_URL ausente"),
    /**
     * Prefixo dos canais pub/sub (o pub/sub do Valkey ignora o banco). Sem ele: `db<N>` pelo banco
     * da `VALKEY_URL` (ver `valkeyEnvPrefix`). O `:` final é opcional.
     */
    VALKEY_CHANNEL_PREFIX: z
      .string()
      .transform((v) => v.trim().replace(/:+$/, ""))
      .pipe(z.string().regex(VALKEY_PREFIX_RE, "use letras, números, _ . - e : (sem espaço nem *)"))
      .optional(),
    BOTBOT_MASTER_KEY: z.string().min(1, "BOTBOT_MASTER_KEY ausente"),
    /** Pasta dos anexos recebidos (a mesma da API); relativo vale a partir da raiz do repositório. */
    FILES_DIR: z
      .string()
      .default("./.data/files")
      .transform((p) => (isAbsolute(p) ? p : resolve(ROOT, p))),
    /**
     * Só para testes (E2E): troca o Baileys pelo socket falso e liga o harness do canal
     * `whatsapp:test` (ver `fake-harness.ts`). Nunca abre conexão com o WhatsApp.
     */
    WHATSAPP_FAKE_SOCKET: z
      .string()
      .optional()
      .transform((v) => v === "1"),
  })
  .superRefine((env, ctx) => {
    if (env.WHATSAPP_FAKE_SOCKET && env.NODE_ENV !== "test") {
      ctx.addIssue({
        code: "custom",
        path: ["WHATSAPP_FAKE_SOCKET"],
        message: "só é aceito com NODE_ENV=test",
      });
    }
  });

export type Env = z.output<typeof EnvSchema>;

/** Valida as variáveis de ambiente; lança com a lista do que falta ou está errado. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Ambiente inválido:\n- ${issues.join("\n- ")}`);
  }
  return parsed.data;
}

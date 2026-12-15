import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { missingS3Vars } from "@botbot/files";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DATABASE_URL: z.url(),
    VALKEY_URL: z.string().min(1, "VALKEY_URL ausente"),
    BOTBOT_MASTER_KEY: z.string().min(1, "BOTBOT_MASTER_KEY ausente"),
    /** Pasta dos arquivos originais; caminho relativo vale a partir da raiz do repositório. */
    FILES_DIR: z
      .string()
      .default("./.data/files")
      .transform((p) => (isAbsolute(p) ? p : resolve(ROOT, p))),
    /** Onde ficam os arquivos: `disk` (FILES_DIR, padrão) ou `s3` (MinIO; exige as S3_*). */
    FILES_DRIVER: z.enum(["disk", "s3"]).default("disk"),
    S3_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    /** Raiz dos dados (as credenciais das assinaturas ficam aqui); a mesma da API. */
    BOTBOT_DATA_DIR: z
      .string()
      .default("./.data")
      .transform((p) => (isAbsolute(p) ? p : resolve(ROOT, p))),
    /** Só para testes e desenvolvimento: aponta um `claude` falso. */
    CLAUDE_BIN: z.string().optional(),
    /** Só para testes e desenvolvimento: aponta um `codex` falso. */
    CODEX_BIN: z.string().optional(),
    OLLAMA_URL: z.string().default("http://127.0.0.1:11434/v1"),
    /** Entregas em paralelo no worker `outbound` (caixas diferentes; uma por vez em cada caixa). */
    OUTBOUND_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    /** Só para testes: troca qualquer alvo de embeddings pelo embedder `fake`. */
    EMBEDDINGS_FAKE: z
      .string()
      .optional()
      .transform((v) => v === "1"),
  })
  .superRefine((env, ctx) => {
    if (env.FILES_DRIVER === "s3") {
      // Só o nome da variável vai na mensagem, nunca o valor.
      for (const name of missingS3Vars(env)) {
        ctx.addIssue({ code: "custom", path: [name], message: "obrigatória com FILES_DRIVER=s3" });
      }
    }
    for (const key of ["CLAUDE_BIN", "CODEX_BIN"] as const) {
      if (env[key] && env.NODE_ENV === "production") {
        ctx.addIssue({ code: "custom", path: [key], message: "não é aceito em produção" });
      }
    }
    if (env.EMBEDDINGS_FAKE && env.NODE_ENV !== "test") {
      ctx.addIssue({
        code: "custom",
        path: ["EMBEDDINGS_FAKE"],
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

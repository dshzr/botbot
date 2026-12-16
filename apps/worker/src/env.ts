import { isIP } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGuardedFetch } from "@botbot/agent";
import { missingS3Vars } from "@botbot/files";
import { VALKEY_PREFIX_RE } from "@botbot/queue";
import { z } from "zod";

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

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
    /** Backup diário do Postgres (+ espelho dos arquivos) no MinIO; exige as S3_*. */
    BACKUP_ENABLED: z
      .enum(["true", "false", "1", "0"], { message: "use true ou false" })
      .default("false")
      .transform((v) => v === "true" || v === "1"),
    /** Cron de 5 campos do backup (padrão 03:00 todo dia). */
    BACKUP_CRON: z.string().default("0 3 * * *"),
    /** Fuso do cron e da data no nome do dump. */
    BACKUP_TZ: z
      .string()
      .default("America/Sao_Paulo")
      .refine(isValidTimeZone, { message: "fuso horário desconhecido (ex.: America/Sao_Paulo)" }),
    /** Bucket dos backups (separado do de arquivos). */
    BACKUP_BUCKET: z.string().default("backups"),
    /** Caminho do `pg_dump` (padrão: o do PATH). */
    PG_DUMP_BIN: z.string().default("pg_dump"),
    /** Raiz dos dados (as credenciais das assinaturas ficam aqui); a mesma da API. */
    BOTBOT_DATA_DIR: z
      .string()
      .default("./.data")
      .transform((p) => (isAbsolute(p) ? p : resolve(ROOT, p))),
    /** Só para testes e desenvolvimento: aponta um `claude` falso. */
    CLAUDE_BIN: z.string().optional(),
    /** Só para testes e desenvolvimento: aponta um `codex` falso. */
    CODEX_BIN: z.string().optional(),
    /** Turnos de conversa em paralelo neste worker (1 a 32); a trava mantém um por conversa. */
    WORKER_TURN_CONCURRENCY: z.coerce
      .number({ message: "use um número inteiro de 1 a 32" })
      .int("use um número inteiro de 1 a 32")
      .min(1, "use um número inteiro de 1 a 32")
      .max(32, "use um número inteiro de 1 a 32")
      .default(4),
    OLLAMA_URL: z.string().default("http://127.0.0.1:11434/v1"),
    /** Entregas em paralelo no worker `outbound` (caixas diferentes; uma por vez em cada caixa). */
    OUTBOUND_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    /**
     * Só para testes (E2E): IPs literais, separados por vírgula, que o fetch estrito dos
     * conectores aceita (ex.: `127.0.0.1` do servidor de teste). Fora de `NODE_ENV=test` recusa subir.
     */
    CONNECTOR_TEST_ALLOW_ADDRESSES: z
      .string()
      .transform((v) =>
        v
          .split(",")
          .map((a) => a.trim())
          .filter(Boolean),
      )
      .refine(
        (list) => list.length > 0 && list.every((a) => isIP(a) !== 0),
        "lista de IPs literais separados por vírgula",
      )
      .optional(),
    /** Só para testes: troca qualquer alvo de embeddings pelo embedder `fake`. */
    EMBEDDINGS_FAKE: z
      .string()
      .optional()
      .transform((v) => v === "1"),
  })
  .superRefine((env, ctx) => {
    if (env.CONNECTOR_TEST_ALLOW_ADDRESSES && env.NODE_ENV !== "test") {
      ctx.addIssue({
        code: "custom",
        path: ["CONNECTOR_TEST_ALLOW_ADDRESSES"],
        message: "só é aceito com NODE_ENV=test",
      });
    }
    if (env.FILES_DRIVER === "s3") {
      // Só o nome da variável vai na mensagem, nunca o valor.
      for (const name of missingS3Vars(env)) {
        ctx.addIssue({ code: "custom", path: [name], message: "obrigatória com FILES_DRIVER=s3" });
      }
    }
    if (env.BACKUP_ENABLED) {
      for (const name of missingS3Vars(env)) {
        // S3_BUCKET é o bucket dos arquivos; o backup usa BACKUP_BUCKET, mas o S3 em si precisa existir.
        if (name === "S3_BUCKET") continue;
        if (env.FILES_DRIVER === "s3") continue; // já apontado acima
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "obrigatória com BACKUP_ENABLED=true",
        });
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

/**
 * Fetch dos conectores (rotas, janela de teste, turno). Sem `CONNECTOR_TEST_ALLOW_ADDRESSES`:
 * `undefined`, e cada uso cai no fetch estrito padrão. Com ela (só `NODE_ENV=test`): estrito, mas
 * com esses endereços liberados.
 */
export function connectorFetchFor(env: Env): typeof fetch | undefined {
  const allow = env.CONNECTOR_TEST_ALLOW_ADDRESSES;
  if (!allow) return undefined;
  return createGuardedFetch({ allowPrivate: false, testOnlyAllowAddresses: allow });
}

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

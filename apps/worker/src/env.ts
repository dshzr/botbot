import { isIP } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGuardedFetch } from "@botbot/agent";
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

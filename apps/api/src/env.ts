import { isIP } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGuardedFetch } from "@botbot/agent";
import { missingS3Vars } from "@botbot/files";
import { VALKEY_PREFIX_RE } from "@botbot/queue";
import { z } from "zod";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DATABASE_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET: use ao menos 32 caracteres"),
    BOTBOT_MASTER_KEY: z.string().min(1, "BOTBOT_MASTER_KEY ausente"),
    API_URL: z.url(),
    WEB_URL: z.url(),
    /**
     * Endereço público da API para o trecho do widget (`<script src=".../api/public/widget.js">`).
     * Vazio: em produção o `WEB_URL` (o proxy manda `/api/*` para a API), fora dela o `API_URL`.
     */
    PUBLIC_API_URL: z.url().optional(),
    /** Exigido no `POST /api/setup` (header `x-setup-token`). Obrigatório em produção. */
    SETUP_TOKEN: z.string().min(16, "SETUP_TOKEN: use ao menos 16 caracteres").optional(),
    /**
     * `trustProxy` do Fastify como **número de saltos** confiáveis (ou lista de IPs/CIDRs dos
     * proxies). Vazio/`0`/`false` = desligado (padrão: `request.ip` é o IP da conexão). Em
     * produção, atrás do proxy reverso que roteia `/api/*` direto para a API: `1` — confia só
     * no proxy imediato e usa a entrada mais à direita do X-Forwarded-For. `true` ("confiar em
     * tudo", pegaria a entrada mais à esquerda, que o cliente forja) é recusado.
     * Ver docs/operacao/topologia.md.
     */
    TRUST_PROXY: z
      .string()
      .optional()
      .refine((v) => v?.trim() !== "true", "use o número de saltos (ex.: 1), não true")
      .transform((v): false | number | string[] => {
        const s = v?.trim() ?? "";
        if (s === "" || s === "false" || s === "0") return false;
        if (/^\d+$/.test(s)) return Number(s);
        return s
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
      }),
    /** Tentativas de login por IP por minuto. */
    LOGIN_RATE_LIMIT: z.coerce.number().int().positive().default(5),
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
    /** Dados do Botbot (credenciais das assinaturas); relativo vale a partir da raiz do repositório. */
    BOTBOT_DATA_DIR: z
      .string()
      .default("./.data")
      .transform((p) => (isAbsolute(p) ? p : resolve(ROOT, p))),
    /** Só para testes e desenvolvimento: aponta um `claude` falso. Padrão: o do Agent SDK fixado. */
    CLAUDE_BIN: z.string().optional(),
    /** Só para testes e desenvolvimento: aponta um `codex` falso. Padrão: o do `@openai/codex` fixado. */
    CODEX_BIN: z.string().optional(),
    /** Registro de onde o painel baixa as versões novas dos CLIs (os testes usam um falso local). */
    NPM_REGISTRY_URL: z
      .url()
      .refine((u) => /^https?:\/\//.test(u), "use uma URL http(s)")
      .default("https://registry.npmjs.org"),
    /** Executável do npm usado na atualização dos CLIs (padrão: o do PATH). */
    NPM_BIN: z.string().min(1).default("npm"),
    OLLAMA_URL: z.string().default("http://127.0.0.1:11434/v1"),
    /** Só para testes: troca qualquer alvo de embeddings pelo embedder `fake`. */
    EMBEDDINGS_FAKE: z
      .string()
      .optional()
      .transform((v) => v === "1"),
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
    /** Só para testes (E2E): as assinaturas respondem pelo provedor-agente falso (R4). */
    AGENT_SUBSCRIPTIONS_FAKE: z
      .string()
      .optional()
      .transform((v) => v === "1"),
    /**
     * Só para testes (E2E): liga as rotas `/api/test/whatsapp/*`, que simulam a leitura do QR e
     * mensagens de contatos no serviço `whatsapp` (também com `WHATSAPP_FAKE_SOCKET=1`).
     */
    WHATSAPP_FAKE_SOCKET: z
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
    for (const key of [
      "EMBEDDINGS_FAKE",
      "AGENT_SUBSCRIPTIONS_FAKE",
      "WHATSAPP_FAKE_SOCKET",
    ] as const) {
      if (env[key] && env.NODE_ENV !== "test") {
        ctx.addIssue({ code: "custom", path: [key], message: "só é aceito com NODE_ENV=test" });
      }
    }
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
    if (env.NODE_ENV === "production" && !env.SETUP_TOKEN) {
      ctx.addIssue({
        code: "custom",
        path: ["SETUP_TOKEN"],
        message: "obrigatório em produção",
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
  // Variável vazia (`SETUP_TOKEN=` no .env) conta como ausente.
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Ambiente inválido:\n- ${issues.join("\n- ")}`);
  }
  return parsed.data;
}

import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { loadMasterKeys } from "@botbot/core";
import { useTestDb } from "@botbot/db/testing";
import { createDiskStore } from "@botbot/files";
import type { KnowledgeJob } from "@botbot/queue";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll } from "vitest";
import type { Env } from "../src/env.ts";
import { buildServer, type ServerDeps } from "../src/server.ts";

export const WEB_URL = "http://localhost:3000";

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    NODE_ENV: "test",
    LOG_LEVEL: "info",
    DATABASE_URL: "postgres://unused",
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
    BOTBOT_MASTER_KEY: randomBytes(32).toString("base64"),
    API_URL: "http://localhost:3001",
    WEB_URL,
    TRUST_PROXY: false,
    LOGIN_RATE_LIMIT: 100,
    VALKEY_URL: "redis://127.0.0.1:1",
    FILES_DIR: "/tmp/botbot-test-unused",
    FILES_DRIVER: "disk",
    S3_REGION: "us-east-1",
    // Só para validar o env: nada grava aqui. O `useTestServer` usa uma pasta temporária real.
    BOTBOT_DATA_DIR: join(tmpdir(), `botbot-test-env-${randomUUID()}`),
    // Nunca o npm de verdade: os testes de atualização sobem um registro falso local.
    NPM_REGISTRY_URL: "http://127.0.0.1:1",
    NPM_BIN: "npm",
    OLLAMA_URL: "http://127.0.0.1:1/v1",
    EMBEDDINGS_FAKE: true,
    AGENT_SUBSCRIPTIONS_FAKE: false,
    WHATSAPP_FAKE_SOCKET: false,
    ...overrides,
  };
}

/** Coleta as linhas de log do pino para inspeção nos testes. */
export class LogCapture extends Writable {
  lines: string[] = [];
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void) {
    this.lines.push(...chunk.toString().split("\n").filter(Boolean));
    cb();
  }
  get text() {
    return this.lines.join("\n");
  }
}

/** URL do Valkey de desenvolvimento (testes que precisam de pub/sub usam canal com prefixo próprio). */
export function valkeyUrl(): string {
  if (!process.env.VALKEY_URL) {
    try {
      process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
    } catch {
      // sem .env: segue com o ambiente
    }
  }
  const url = process.env.VALKEY_URL;
  if (!url) throw new Error("VALKEY_URL não definida (rode `pnpm db:up` e confira o .env)");
  return url;
}

/** Servidor com banco temporário próprio (um por arquivo de teste). */
export function useTestServer(
  overrides: Partial<Env> = {},
  deps: Partial<
    Pick<
      ServerDeps,
      | "playgroundPingMs"
      | "embedderFor"
      | "urlLookup"
      | "enqueue"
      | "subscriptions"
      | "cliUpdater"
      | "createProvider"
      | "realtime"
      | "publicChat"
      | "pipeline"
      | "connectorFetch"
      | "whatsapp"
      | "copilot"
      | "mcpRateLimitPerMin"
    >
  > = {},
) {
  const t = useTestDb();
  const logs = new LogCapture();
  let app: FastifyInstance;
  /** Jobs de conhecimento enfileirados pela API (fila falsa, em memória). */
  const jobs: KnowledgeJob[] = [];
  const filesDir = mkdtempSync(join(tmpdir(), "botbot-api-files-"));
  const files = createDiskStore(filesDir);
  /** Pasta de dados (credenciais das assinaturas) só deste arquivo; apagada no fim. */
  const dataDir = mkdtempSync(join(tmpdir(), "botbot-api-data-"));

  beforeAll(async () => {
    const env = testEnv({ BOTBOT_DATA_DIR: dataDir, ...overrides });
    app = buildServer({
      db: t.db(),
      keys: loadMasterKeys({ BOTBOT_MASTER_KEY: env.BOTBOT_MASTER_KEY }),
      env,
      logStream: logs,
      files,
      enqueue: async (job) => {
        jobs.push(job);
      },
      ...deps,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    rmSync(filesDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  return { app: () => app, db: t.db, logs, jobs, files, filesDir, dataDir };
}

export const owner = {
  name: "Wellington",
  email: "dono@example.com",
  password: "senha-forte-123",
  workspaceName: "Minha empresa",
};

/** Cookie `nome=valor` das respostas `set-cookie` (sem atributos). */
export function cookieHeader(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

export async function login(app: FastifyInstance, email = owner.email, password = owner.password) {
  return app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: WEB_URL },
    payload: { email, password },
  });
}

/** Dono criado e logado; devolve um `inject` já com o cookie. */
export function useOwner(
  s: ReturnType<typeof useTestServer>,
  headers: Record<string, string> = {},
) {
  let cookie = "";
  let workspaceId = "";
  let userId = "";
  beforeAll(async () => {
    const setup = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      headers,
      payload: owner,
    });
    workspaceId = setup.json().workspace.id;
    userId = setup.json().user.id;
    cookie = cookieHeader((await login(s.app())).headers["set-cookie"]);
  });
  return {
    workspaceId: () => workspaceId,
    userId: () => userId,
    cookie: () => cookie,
    req: (app: FastifyInstance, opts: InjectOptions) =>
      app.inject({ ...opts, headers: { ...opts.headers, cookie } }),
  };
}

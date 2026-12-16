// Sobe a API para o E2E: recria o banco `botbot_e2e` (limpo a cada execução), aplica as
// migrations e importa a entrada da API com um ambiente próprio (NODE_ENV=test).
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runMigrations } from "@botbot/db";
import postgres from "postgres";
import { adminDatabaseUrl, e2eValkeyUrl } from "./db.ts";
import {
  E2E_API_URL,
  E2E_DATA_DIR,
  E2E_DB_NAME,
  E2E_FAKE_CLI_DIR,
  E2E_FILES_DIR,
  E2E_MASTER_KEY,
  E2E_VALKEY_DB,
  E2E_WEB_URL,
} from "./ports.ts";

const admin = adminDatabaseUrl();

const sql = postgres(admin, { max: 1, onnotice: () => {} });
await sql.unsafe(`DROP DATABASE IF EXISTS ${E2E_DB_NAME} WITH (FORCE)`);
await sql.unsafe(`CREATE DATABASE ${E2E_DB_NAME}`);
await sql.end();

const url = new URL(admin);
url.pathname = `/${E2E_DB_NAME}`;
await runMigrations(url.toString());

// CLIs falsos das assinaturas (os mesmos dos testes da API), rodados por um lançador `sh`
// com o `node` atual. Pastas limpas a cada execução.
for (const dir of [E2E_DATA_DIR, E2E_FAKE_CLI_DIR]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}
function fakeCli(name: string, fixture: string): string {
  const path = join(E2E_FAKE_CLI_DIR, name);
  const script = fileURLToPath(new URL(`../apps/api/test/fixtures/${fixture}`, import.meta.url));
  writeFileSync(
    path,
    `#!/bin/sh\nFAKE_DIR='${E2E_FAKE_CLI_DIR}' exec '${process.execPath}' '${script}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: url.toString(),
  API_URL: E2E_API_URL,
  WEB_URL: E2E_WEB_URL,
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  BOTBOT_MASTER_KEY: E2E_MASTER_KEY,
  VALKEY_URL: e2eValkeyUrl(E2E_VALKEY_DB),
  FILES_DIR: E2E_FILES_DIR,
  EMBEDDINGS_FAKE: "1",
  BOTBOT_DATA_DIR: E2E_DATA_DIR,
  CLAUDE_BIN: fakeCli("claude", "fake-claude-cli.ts"),
  CODEX_BIN: fakeCli("codex", "fake-codex-cli.ts"),
  // Turno das assinaturas pelo provedor-agente falso (só com NODE_ENV=test).
  AGENT_SUBSCRIPTIONS_FAKE: "1",
  // Rotas /api/test/whatsapp/* do harness (ver e2e/README.md).
  WHATSAPP_FAKE_SOCKET: "1",
  LOGIN_RATE_LIMIT: "50",
  LOG_LEVEL: "warn",
  // Ferramentas de conector no E2E chamam o servidor HTTP local do teste (só com NODE_ENV=test).
  CONNECTOR_TEST_ALLOW_ADDRESSES: "127.0.0.1",
});
// Sem token de setup no E2E: a tela /configurar não pede o campo.
delete process.env.SETUP_TOKEN;
delete process.env.TRUST_PROXY;

await import("../apps/api/src/index.ts");

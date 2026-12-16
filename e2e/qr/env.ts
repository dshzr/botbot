// Pilha local para o teste REAL do QR (sem harness): banco botbot_qr, Valkey db12, portas 3400/3401.
// Credenciais do Postgres/Valkey vêm do .env do repositório principal (lido só pelo processo).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const STACK_DIR = "/Users/wellington/OpenBot/Agents/agent-02388de3-1913-4332-9e42-b6ce1243f4e4/qr-stack";
export const DB_NAME = "botbot_qr";
export const API_URL = "http://localhost:3401";
export const WEB_URL = "http://localhost:3400";

process.loadEnvFile("/Users/wellington/Documents/botbot/.env");
const admin = process.env.DATABASE_URL;
const valkey = process.env.VALKEY_URL;
if (!admin || !valkey) throw new Error("DATABASE_URL/VALKEY_URL ausentes no .env principal");
export const ADMIN_DATABASE_URL = admin;
const db = new URL(admin);
db.pathname = `/${DB_NAME}`;
const vk = new URL(valkey);
vk.pathname = "/12";

/** Segredos próprios desta pilha, gerados uma vez (arquivo 600 no workspace do agente). */
const secretsFile = `${STACK_DIR}/secrets.json`;
if (!existsSync(secretsFile)) {
  writeFileSync(
    secretsFile,
    JSON.stringify({
      BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
      BOTBOT_MASTER_KEY: randomBytes(32).toString("base64"),
    }),
    { mode: 0o600 },
  );
}
const secrets = JSON.parse(readFileSync(secretsFile, "utf8"));

for (const k of Object.keys(process.env)) {
  if (/^(SETUP_TOKEN|TRUST_PROXY|PUBLIC_API_URL|BOTBOT_MASTER_KEY_PREVIOUS|.*_FAKE.*|CLAUDE_BIN|CODEX_BIN)$/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  NODE_ENV: "development",
  LOG_LEVEL: "info",
  DATABASE_URL: db.toString(),
  VALKEY_URL: vk.toString(),
  API_URL,
  WEB_URL,
  FILES_DIR: `${STACK_DIR}/files`,
  BOTBOT_DATA_DIR: `${STACK_DIR}/data`,
  ...secrets,
});

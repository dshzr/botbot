// Sobe a API para o E2E: recria o banco `botbot_e2e` (limpo a cada execução), aplica as
// migrations e importa a entrada da API com um ambiente próprio (NODE_ENV=test).
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { runMigrations } from "@botbot/db";
import postgres from "postgres";
import { E2E_API_URL, E2E_DB_NAME, E2E_WEB_URL } from "./ports.ts";

try {
  process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch {
  // sem .env: usa o ambiente
}
const admin = process.env.DATABASE_URL;
if (!admin) throw new Error("DATABASE_URL não definida (rode `pnpm db:up` e confira o .env)");

const sql = postgres(admin, { max: 1, onnotice: () => {} });
await sql.unsafe(`DROP DATABASE IF EXISTS ${E2E_DB_NAME} WITH (FORCE)`);
await sql.unsafe(`CREATE DATABASE ${E2E_DB_NAME}`);
await sql.end();

const url = new URL(admin);
url.pathname = `/${E2E_DB_NAME}`;
await runMigrations(url.toString());

Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: url.toString(),
  API_URL: E2E_API_URL,
  WEB_URL: E2E_WEB_URL,
  BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  BOTBOT_MASTER_KEY: randomBytes(32).toString("base64"),
  LOGIN_RATE_LIMIT: "50",
  LOG_LEVEL: "warn",
});
// Sem token de setup no E2E: a tela /configurar não pede o campo.
delete process.env.SETUP_TOKEN;
delete process.env.TRUST_PROXY;

await import("../apps/api/src/index.ts");

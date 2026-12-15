// Sobe o serviço `whatsapp` para o E2E em modo falso (NODE_ENV=test + WHATSAPP_FAKE_SOCKET=1):
// socket falso, nunca abre conexão com o WhatsApp. Mesmo banco da API (`start-api.ts` o recria) e
// Valkey lógico 15. Uso do harness: e2e/README.md.
import { adminDatabaseUrl, e2eValkeyUrl } from "./db.ts";
import { E2E_DB_NAME, E2E_FILES_DIR, E2E_MASTER_KEY, E2E_VALKEY_DB } from "./ports.ts";

const url = new URL(adminDatabaseUrl());
url.pathname = `/${E2E_DB_NAME}`;

Object.assign(process.env, {
  NODE_ENV: "test",
  WHATSAPP_FAKE_SOCKET: "1",
  DATABASE_URL: url.toString(),
  VALKEY_URL: e2eValkeyUrl(E2E_VALKEY_DB),
  BOTBOT_MASTER_KEY: E2E_MASTER_KEY,
  FILES_DIR: E2E_FILES_DIR,
  LOG_LEVEL: "info",
});
delete process.env.BOTBOT_MASTER_KEY_PREVIOUS;

await import("../apps/whatsapp/src/index.ts");

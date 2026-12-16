// Sobe o worker de indexação para o E2E: mesmo banco da API (`start-api.ts` o recria), embeddings
// falsos (NODE_ENV=test + EMBEDDINGS_FAKE=1), pasta de arquivos temporária e Valkey lógico 15.
import { adminDatabaseUrl, e2eValkeyUrl } from "./db.ts";
import { E2E_DB_NAME, E2E_FILES_DIR, E2E_MASTER_KEY, E2E_VALKEY_DB } from "./ports.ts";

const url = new URL(adminDatabaseUrl());
url.pathname = `/${E2E_DB_NAME}`;

Object.assign(process.env, {
  NODE_ENV: "test",
  EMBEDDINGS_FAKE: "1",
  DATABASE_URL: url.toString(),
  VALKEY_URL: e2eValkeyUrl(E2E_VALKEY_DB),
  BOTBOT_MASTER_KEY: E2E_MASTER_KEY,
  FILES_DIR: E2E_FILES_DIR,
  LOG_LEVEL: "info",
  // Ferramentas de conector no E2E chamam o servidor HTTP local do teste (só com NODE_ENV=test).
  CONNECTOR_TEST_ALLOW_ADDRESSES: "127.0.0.1",
});
delete process.env.BOTBOT_MASTER_KEY_PREVIOUS;

await import("../apps/worker/src/index.ts");

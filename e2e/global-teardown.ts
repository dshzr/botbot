// Remove o banco, a pasta de arquivos e a fila do E2E no fim (start-api.ts o recria na próxima execução).
import { rm } from "node:fs/promises";
import { createKnowledgeQueue } from "@botbot/queue";
import postgres from "postgres";
import { adminDatabaseUrl, e2eValkeyUrl } from "./db.ts";
import {
  E2E_DATA_DIR,
  E2E_DB_NAME,
  E2E_FAKE_CLI_DIR,
  E2E_FILES_DIR,
  E2E_VALKEY_DB,
} from "./ports.ts";

export default async function globalTeardown() {
  const sql = postgres(adminDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`DROP DATABASE IF EXISTS ${E2E_DB_NAME} WITH (FORCE)`);
  } finally {
    await sql.end();
  }
  for (const dir of [E2E_FILES_DIR, E2E_DATA_DIR, E2E_FAKE_CLI_DIR]) {
    await rm(dir, { recursive: true, force: true });
  }
  const queue = createKnowledgeQueue(e2eValkeyUrl(E2E_VALKEY_DB));
  try {
    await queue.obliterate({ force: true });
  } finally {
    await queue.close();
  }
}

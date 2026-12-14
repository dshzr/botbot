// Remove o banco do E2E no fim (start-api.ts o recria na próxima execução).
import postgres from "postgres";
import { adminDatabaseUrl } from "./db.ts";
import { E2E_DB_NAME } from "./ports.ts";

export default async function globalTeardown() {
  const sql = postgres(adminDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`DROP DATABASE IF EXISTS ${E2E_DB_NAME} WITH (FORCE)`);
  } finally {
    await sql.end();
  }
}

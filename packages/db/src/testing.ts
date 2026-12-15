import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll } from "vitest";
import { createDb, type Db, runMigrations, workspaces } from "./index.ts";

function adminUrl(): string {
  if (!process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
    } catch {
      // sem .env: segue com o ambiente
    }
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL não definida (rode `pnpm db:up` e confira o .env)");
  return url;
}

/** Cria um banco temporário por arquivo de teste, com migrations, e o remove no fim. */
export function useTestDb(): { db: () => Db; url: () => string } {
  const admin = adminUrl();
  const name = `botbot_test_${randomBytes(6).toString("hex")}`;
  const testUrl = new URL(admin);
  testUrl.pathname = `/${name}`;
  let db: Db;

  beforeAll(async () => {
    const sql = postgres(admin, { max: 1, onnotice: () => {} });
    await sql.unsafe(`CREATE DATABASE ${name}`);
    await sql.end();
    await runMigrations(testUrl.toString());
    db = createDb(testUrl.toString());
  });

  afterAll(async () => {
    await db?.close();
    const sql = postgres(admin, { max: 1, onnotice: () => {} });
    await sql.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await sql.end();
  });

  return { db: () => db, url: () => testUrl.toString() };
}

export async function makeWorkspace(db: Db, name = "Workspace") {
  const [row] = await db.insert(workspaces).values({ name }).returning();
  if (!row) throw new Error("falha ao criar workspace");
  return row;
}

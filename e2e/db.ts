import { fileURLToPath } from "node:url";

/** URL de administração do Postgres (a do `.env` raiz, banco `botbot`). */
export function adminDatabaseUrl(): string {
  try {
    process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
  } catch {
    // sem .env: usa o ambiente
  }
  const admin = process.env.DATABASE_URL;
  if (!admin) throw new Error("DATABASE_URL não definida (rode `pnpm db:up` e confira o .env)");
  return admin;
}

/** URL do Valkey do `.env` apontada para o banco lógico do E2E. */
export function e2eValkeyUrl(db: number): string {
  adminDatabaseUrl(); // carrega o .env
  const raw = process.env.VALKEY_URL;
  if (!raw) throw new Error("VALKEY_URL não definida (rode `pnpm db:up` e confira o .env)");
  const url = new URL(raw);
  url.pathname = `/${db}`;
  return url.toString();
}

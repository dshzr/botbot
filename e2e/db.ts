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

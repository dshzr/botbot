// Cria o banco descartável botbot_qr (se não existir) e aplica as migrations SÓ nele.
import { runMigrations } from "@botbot/db";
import postgres from "postgres";
import { ADMIN_DATABASE_URL, DB_NAME } from "./env.ts";

const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
const [row] = await sql`select 1 as ok from pg_database where datname = ${DB_NAME}`;
if (!row) await sql.unsafe(`CREATE DATABASE ${DB_NAME}`);
await sql.end();
await runMigrations(process.env.DATABASE_URL as string);
console.log(`banco ${DB_NAME} pronto`);

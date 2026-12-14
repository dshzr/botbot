import { fileURLToPath, pathToFileURL } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client.ts";

export const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

export async function runMigrations(url: string): Promise<void> {
  const db = createDb(url);
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await db.close();
  }
}

/**
 * O módulo foi executado direto (`node src/migrate.ts`)? Compara URLs normalizadas: com
 * `file://${argv[1]}` um caminho com espaço ou acento (codificado em `import.meta.url`)
 * nunca batia e o `pnpm db:migrate` saía sem fazer nada.
 */
export function isEntrypoint(metaUrl: string, argv1: string | undefined): boolean {
  return argv1 !== undefined && metaUrl === pathToFileURL(argv1).href;
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL não definida");
  await runMigrations(url);
  console.log("migrations aplicadas");
}

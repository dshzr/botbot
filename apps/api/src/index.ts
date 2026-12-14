import { loadMasterKeys } from "@botbot/core";
import { createDb } from "@botbot/db";
import { loadEnv } from "./env.ts";
import { buildServer } from "./server.ts";

// Entrada do processo: valida o ambiente e sobe o servidor. Não roda migrations.
const env = loadEnv();
const keys = loadMasterKeys(process.env);
const db = createDb(env.DATABASE_URL);
const app = buildServer({ db, keys, env });

const port = Number(new URL(env.API_URL).port || 3001);
const host = env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1";

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}

await app.listen({ port, host });

import { loadMasterKeys } from "@botbot/core";
import { createDb } from "@botbot/db";
import { createDiskStore } from "@botbot/files";
import { createKnowledgeQueue, enqueueKnowledge } from "@botbot/queue";
import { connectorFetchFor, loadEnv } from "./env.ts";
import { buildServer } from "./server.ts";

// Entrada do processo: valida o ambiente e sobe o servidor. Não roda migrations.
const env = loadEnv();
const keys = loadMasterKeys(process.env);
const db = createDb(env.DATABASE_URL);
const queue = createKnowledgeQueue(env.VALKEY_URL);
const connectorFetch = connectorFetchFor(env);
const app = buildServer({
  db,
  keys,
  env,
  files: createDiskStore(env.FILES_DIR),
  enqueue: (job) => enqueueKnowledge(queue, job),
  ...(connectorFetch ? { connectorFetch } : {}),
});

const port = Number(new URL(env.API_URL).port || 3001);
const host = env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1";

queue.on("error", (err) => app.log.error({ errorType: err.name }, "erro na fila"));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await queue.close();
    await db.close();
    process.exit(0);
  });
}

await app.listen({ port, host });

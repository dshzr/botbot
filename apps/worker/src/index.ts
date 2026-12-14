import { createGuardedFetch } from "@botbot/agent";
import { loadMasterKeys } from "@botbot/core";
import { createDb } from "@botbot/db";
import { createDiskStore } from "@botbot/files";
import { createKnowledgeQueue } from "@botbot/queue";
import { loadEnv } from "./env.ts";
import { createLogger } from "./logger.ts";
import { startWorker } from "./worker.ts";

// Entrada do processo: valida o ambiente, sobe o worker da fila `knowledge` e espera o SIGTERM.
const env = loadEnv();
const log = createLogger(env);
const db = createDb(env.DATABASE_URL);
const queue = createKnowledgeQueue(env.VALKEY_URL);

const worker = startWorker(
  {
    db,
    files: createDiskStore(env.FILES_DIR),
    // Páginas do dono: bloqueia também rede privada e loopback.
    fetchImpl: createGuardedFetch({ allowPrivate: false }),
    keys: loadMasterKeys(process.env),
    queue,
    log,
    nodeEnv: env.NODE_ENV,
    ollamaUrl: env.OLLAMA_URL,
    embeddingsFake: env.EMBEDDINGS_FAKE,
  },
  env.VALKEY_URL,
);
queue.on("error", (err) => log.error({ errorType: err.name }, "erro na fila"));
log.info("worker de conhecimento no ar");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    // `close()` espera os jobs em andamento terminarem.
    try {
      await worker.close();
      await queue.close();
      await db.close();
      process.exit(0);
    } catch (err) {
      log.error({ errorType: err instanceof Error ? err.name : typeof err }, "falha ao encerrar");
      process.exit(1);
    }
  });
}

import { createGuardedFetch, createProvider } from "@botbot/agent";
import {
  defaultChannelRegistry,
  registerChannel,
  webChatChannel,
  whatsappChannel,
} from "@botbot/channels";
import { loadMasterKeys } from "@botbot/core";
import { createDb } from "@botbot/db";
import { createFileStore, createS3Bucket, s3OptionsFromEnv } from "@botbot/files";
import {
  closePipelineQueues,
  createBackupQueue,
  createKnowledgeQueue,
  createPipelineQueues,
  createValkey,
  eventsChannel,
  scheduleDailyBackup,
  valkeyEnvPrefix,
} from "@botbot/queue";
import { connectorFetchFor, loadEnv } from "./env.ts";
import { startBackupWorker } from "./jobs/backup.ts";
import { createLogger } from "./logger.ts";
import { DEFAULT_TIMING } from "./pipeline/deps.ts";
import { createTurnAborts } from "./pipeline/events.ts";
import { startPipelineWorkers } from "./pipeline/workers.ts";
import { startWorker } from "./worker.ts";

/** Prefixo das travas de conversa no Valkey. */
const LOCK_PREFIX = "botbot:lock";

// Entrada do processo: valida o ambiente, sobe o worker da fila `knowledge` e os do atendimento
// (`inbound`, `outbound`, `conversation-timers`) e espera o SIGTERM.
const env = loadEnv();
const log = createLogger(env);
const db = createDb(env.DATABASE_URL);
const files = createFileStore(env);
const connectorFetch = connectorFetchFor(env);
const keys = loadMasterKeys(process.env);
const queue = createKnowledgeQueue(env.VALKEY_URL);
const pipelineQueues = createPipelineQueues(env.VALKEY_URL);
const valkey = createValkey(env.VALKEY_URL);
// Prefixo de ambiente dos canais pub/sub: o pub/sub do Valkey ignora o número do banco.
const channelPrefix = valkeyEnvPrefix(env.VALKEY_URL, env.VALKEY_CHANNEL_PREFIX);
valkey.on("error", (err) => log.error({ errorType: err.name }, "erro na conexão do Valkey"));

// Widget e página pública: a resposta chega ao visitante pelo WebSocket (evento da mensagem).
registerChannel(webChatChannel("widget"));
registerChannel(webChatChannel("pagina_publica"));
// WhatsApp: o worker planeja e conta o limite; quem envia é o serviço `whatsapp` (pelo Valkey).
const whatsapp = whatsappChannel({
  db,
  valkey,
  eventsChannel: eventsChannel(channelPrefix),
  prefix: channelPrefix,
  log,
});
registerChannel(whatsapp);

const worker = startWorker(
  {
    db,
    files,
    // Páginas do dono: bloqueia também rede privada e loopback.
    fetchImpl: createGuardedFetch({ allowPrivate: false }),
    keys,
    queue,
    log,
    nodeEnv: env.NODE_ENV,
    ollamaUrl: env.OLLAMA_URL,
    embeddingsFake: env.EMBEDDINGS_FAKE,
  },
  env.VALKEY_URL,
);
queue.on("error", (err) => log.error({ errorType: err.name }, "erro na fila"));

const pipeline = await startPipelineWorkers(
  {
    db,
    files,
    keys,
    log,
    nodeEnv: env.NODE_ENV,
    ollamaUrl: env.OLLAMA_URL,
    embeddingsFake: env.EMBEDDINGS_FAKE,
    valkey,
    queues: pipelineQueues,
    channels: defaultChannelRegistry(),
    createProvider,
    providerOptions: {
      nodeEnv: env.NODE_ENV,
      dataDir: env.BOTBOT_DATA_DIR,
      ...(env.CLAUDE_BIN ? { claudeBin: env.CLAUDE_BIN } : {}),
      ...(env.CODEX_BIN ? { codexBin: env.CODEX_BIN } : {}),
    },
    eventsChannel: eventsChannel(channelPrefix),
    lockPrefix: LOCK_PREFIX,
    timing: DEFAULT_TIMING,
    aborts: createTurnAborts(),
    now: () => new Date(),
    ...(connectorFetch ? { connectorFetch } : {}),
  },
  env.VALKEY_URL,
  { outboundConcurrency: env.OUTBOUND_CONCURRENCY, turnConcurrency: env.WORKER_TURN_CONCURRENCY },
);
log.info(
  { turnConcurrency: env.WORKER_TURN_CONCURRENCY, outboundConcurrency: env.OUTBOUND_CONCURRENCY },
  "worker do atendimento no ar",
);

// Backup diário: com BACKUP_ENABLED=false nada é agendado (e um agendamento antigo é removido).
const backupQueue = createBackupQueue(env.VALKEY_URL);
backupQueue.on("error", (err) => log.error({ errorType: err.name }, "erro na fila de backup"));
await scheduleDailyBackup(backupQueue, {
  enabled: env.BACKUP_ENABLED,
  cron: env.BACKUP_CRON,
  tz: env.BACKUP_TZ,
});
const backupWorker = env.BACKUP_ENABLED
  ? startBackupWorker(
      {
        databaseUrl: env.DATABASE_URL,
        pgDumpBin: env.PG_DUMP_BIN,
        tz: env.BACKUP_TZ,
        // Dumps grandes: até 10 min por requisição ao MinIO.
        backups: createS3Bucket({
          ...s3OptionsFromEnv(env, env.BACKUP_BUCKET),
          requestTimeoutMs: 600_000,
        }),
        mirrorSource: env.FILES_DRIVER === "s3" ? createS3Bucket(s3OptionsFromEnv(env)) : null,
        log,
      },
      env.VALKEY_URL,
    )
  : null;
log.info(
  env.BACKUP_ENABLED ? { cron: env.BACKUP_CRON, tz: env.BACKUP_TZ } : {},
  env.BACKUP_ENABLED ? "backup diário agendado" : "backup diário desligado (BACKUP_ENABLED=false)",
);
// O E2E espera esta linha para começar (a fila `knowledge` e as do atendimento já estão de pé).
log.info("worker de conhecimento no ar");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    // `close()` espera os jobs em andamento terminarem.
    try {
      await pipeline.close();
      await whatsapp.close();
      await worker.close();
      await backupWorker?.close();
      await Promise.all([queue.close(), backupQueue.close(), closePipelineQueues(pipelineQueues)]);
      await valkey.quit();
      await db.close();
      process.exit(0);
    } catch (err) {
      log.error({ errorType: err instanceof Error ? err.name : typeof err }, "falha ao encerrar");
      process.exit(1);
    }
  });
}
